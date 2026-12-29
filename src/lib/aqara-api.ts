/*
 * Client for the Aqara Open API v3: signature, request queue and the intents the adapter uses.
 * Nothing in here logs; error texts never contain keys, tokens or the account.
 */
import { createHash, randomBytes } from 'node:crypto';

export const REGIONS: Record<string, string> = {
    eu: 'open-ger.aqara.com',
    us: 'open-usa.aqara.com',
    cn: 'open-cn.aqara.com',
    kr: 'open-kr.aqara.com',
    ru: 'open-ru.aqara.com',
    sg: 'open-sg.aqara.com',
};

/** The key is not valid at this server: wrong value, wrong region or project not approved. */
export const CODE_BAD_SIGN = 106;
/** The key is valid, the access token is missing, wrong or expired. */
export const CODE_BAD_TOKEN = 108;
/** Too many requests. */
export const CODE_TOO_MANY = 429;
/** Codes that a new access token cures. */
export const CODES_ACCESS_TOKEN: readonly number[] = [CODE_BAD_TOKEN, 109, 2004, 2005];
/** Codes that only a new login cures. */
export const CODES_REFRESH_TOKEN: readonly number[] = [2006, 2007];

export interface AqaraKeys {
    region: string;
    appId: string;
    keyId: string;
    appKey: string;
}

export interface AqaraTokens {
    accessToken: string;
    refreshToken: string;
    /** seconds, as a string */
    expiresIn: string;
    openId: string;
}

export interface AqaraDevice {
    did: string;
    deviceName: string;
    model: string;
    modelType: number;
    /** 1: online, 0: offline */
    state: number;
    firmwareVersion: string;
    parentDid: string;
    positionId: string;
}

export interface AqaraResourceInfo {
    resourceId: string;
    name: string;
    description: string | null;
    /** sum of 1: read, 2: report, 4: write */
    access: number;
    /** JSON text of an object name -> value, or null */
    enums: string | null;
    minValue: number | string | null;
    maxValue: number | string | null;
    unit: number | string | null;
    defaultValue: string | null;
    model: string;
}

export interface AqaraResourceValue {
    subjectId: string;
    resourceId: string;
    value: string;
    timeStamp: number;
}

export interface AqaraScene {
    sceneId: string;
    name: string;
    positionId: string;
}

export interface AqaraLinkage {
    linkageId: string;
    name: string;
    positionId: string;
    /** 1: enabled, 0: disabled */
    enable: number;
}

interface Reply {
    code: number;
    message?: string | null;
    msgDetails?: string | null;
    result?: unknown;
}

interface Page<T> {
    data?: T[];
    totalCount?: number;
}

type FetchLike = (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface AqaraApiOptions {
    /** replaces the global fetch in tests */
    fetch?: FetchLike;
    /** timeout of one request in ms */
    timeout?: number;
    /** pause between two requests in ms; only made if delay is given */
    gap?: number;
    /** waits the given time; the adapter passes its own delay, which ends with the adapter */
    delay?: (ms: number) => Promise<void>;
    /** called with new tokens before any further request is sent */
    onTokens?: (tokens: AqaraTokens) => Promise<void>;
}

/** An answer of the cloud with a code other than 0, or a failed request (code -1). */
export class AqaraError extends Error {
    public constructor(
        public readonly code: number,
        public readonly intent: string,
        detail: string,
    ) {
        super(`Aqara error ${code} at ${intent}${detail ? `: ${detail}` : ''}`);
        this.name = 'AqaraError';
    }
}

/**
 * Builds the value of the Sign header.
 *
 * @param keys app id, key id and app key
 * @param nonce random text of this request
 * @param time time of this request in ms
 * @param accessToken token of the account, left out before the login
 */
export function sign(keys: AqaraKeys, nonce: string, time: string, accessToken?: string): string {
    const token = accessToken ? `Accesstoken=${accessToken}&` : '';
    const base = `${token}Appid=${keys.appId}&Keyid=${keys.keyId}&Nonce=${nonce}&Time=${time}${keys.appKey}`;
    return createHash('md5').update(base.toLowerCase()).digest('hex');
}

const PAGE_SIZE = 50;
/** devices per request for values; the documentation names no limit */
const VALUE_BATCH = 20;
const MAX_PAGES = 40;

/** Talks to one server of the Aqara cloud with one set of keys. */
export class AqaraApi {
    public accessToken = '';
    private readonly host: string;
    private readonly fetch: FetchLike;
    private readonly timeout: number;
    private readonly gap: number;
    private readonly delay?: (ms: number) => Promise<void>;
    private readonly onTokens?: (tokens: AqaraTokens) => Promise<void>;
    private queue: Promise<unknown> = Promise.resolve();
    private stopped = false;
    private readonly abort = new AbortController();

    public constructor(
        private readonly keys: AqaraKeys,
        options: AqaraApiOptions = {},
    ) {
        const host = REGIONS[keys.region];
        if (!host) {
            throw new Error(`Unknown region "${keys.region}"`);
        }
        this.host = host;
        this.fetch = options.fetch ?? fetch;
        this.timeout = options.timeout ?? 15_000;
        this.gap = options.gap ?? 250;
        this.delay = options.delay;
        this.onTokens = options.onTokens;
    }

    /** Lets the running, every waiting and every later request fail; used on unload. */
    public stop(): void {
        this.stopped = true;
        this.abort.abort();
    }

    /**
     * Sends one intent. Requests run one after the other with a short pause in between.
     *
     * @param intent name of the intent
     * @param data its data
     * @param withToken false for the calls before the login
     */
    public call<T>(intent: string, data: unknown, withToken = true): Promise<T> {
        return this.enqueue(() => this.send<T>(intent, data, withToken));
    }

    private enqueue<T>(action: () => Promise<T>): Promise<T> {
        const run = this.queue.then(action);
        this.queue = run.then(
            () => this.pause(),
            () => this.pause(),
        );
        return run;
    }

    private pause(): Promise<void> {
        if (this.stopped || this.gap <= 0 || !this.delay) {
            return Promise.resolve();
        }
        return this.delay(this.gap);
    }

    private async send<T>(intent: string, data: unknown, withToken: boolean): Promise<T> {
        if (this.stopped) {
            throw new AqaraError(-1, intent, 'adapter is stopping');
        }
        const token = withToken ? this.accessToken : '';
        if (withToken && !token) {
            throw new AqaraError(CODE_BAD_TOKEN, intent, 'not logged in');
        }
        const nonce = randomBytes(8).toString('hex');
        const time = String(Date.now());
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Appid: this.keys.appId,
            Keyid: this.keys.keyId,
            Nonce: nonce,
            Time: time,
            Sign: sign(this.keys, nonce, time, token),
            Lang: 'en',
        };
        if (token) {
            headers.Accesstoken = token;
        }
        let status: number;
        let text: string;
        try {
            const response = await this.fetch(`https://${this.host}/v3.0/open/api`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ intent, data }),
                signal: AbortSignal.any([AbortSignal.timeout(this.timeout), this.abort.signal]),
            });
            status = response.status;
            text = await response.text();
        } catch (e) {
            // the error of fetch names the host at most, never the headers
            const name = e instanceof Error ? e.name : 'Error';
            throw new AqaraError(-1, intent, name === 'TimeoutError' ? 'timeout' : 'server not reachable');
        }
        let reply: Reply;
        try {
            reply = JSON.parse(text) as Reply;
        } catch {
            throw new AqaraError(-1, intent, `HTTP ${status}, answer is not JSON`);
        }
        if (typeof reply?.code !== 'number') {
            throw new AqaraError(-1, intent, `HTTP ${status}, answer has no code`);
        }
        if (reply.code !== 0) {
            // the details of a failed login could repeat the account or the code, so they are left out there
            const details = intent.startsWith('config.auth.') ? null : reply.msgDetails;
            throw new AqaraError(reply.code, intent, [reply.message, details].filter(Boolean).join(' '));
        }
        return reply.result as T;
    }

    private async pages<T>(intent: string, data: Record<string, unknown>): Promise<T[]> {
        const all: T[] = [];
        for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
            const page = await this.call<Page<T> | null>(intent, { ...data, pageNum, pageSize: PAGE_SIZE });
            if (!Array.isArray(page?.data)) {
                // an empty account has an empty list; no list at all must not look like "everything is gone"
                throw new AqaraError(-1, intent, 'answer has no list');
            }
            const rows = page.data;
            all.push(...rows);
            const total = page.totalCount;
            if (rows.length === 0 || (typeof total === 'number' ? all.length >= total : rows.length < PAGE_SIZE)) {
                break;
            }
        }
        return all;
    }

    /**
     * Tells whether the keys are valid at this server, without a login: the cloud answers 108 then, 106 otherwise.
     */
    public async keysAreValid(): Promise<boolean> {
        try {
            await this.call('query.position.info', { pageNum: 1, pageSize: 1 }, false);
            return true;
        } catch (e) {
            if (e instanceof AqaraError && e.code === CODE_BAD_TOKEN) {
                return true;
            }
            if (e instanceof AqaraError && e.code === CODE_BAD_SIGN) {
                return false;
            }
            throw e;
        }
    }

    /**
     * Asks the cloud to send an authorization code to the account. Succeeds even for an unknown account.
     *
     * @param account e-mail address or phone number of the Aqara account
     */
    public async requestAuthCode(account: string): Promise<void> {
        await this.call('config.auth.getAuthCode', { account, accountType: 0, accessTokenValidity: '7d' }, false);
    }

    /**
     * Exchanges the authorization code for tokens.
     *
     * @param account the account the code was sent to
     * @param authCode the code from the mail
     */
    public login(account: string, authCode: string): Promise<AqaraTokens> {
        const intent = 'config.auth.getToken';
        return this.enqueue(async () =>
            this.take(await this.send<AqaraTokens>(intent, { authCode, account, accountType: 0 }, false), intent),
        );
    }

    /**
     * Gets new tokens. The old access token and the old refresh token are invalid afterwards.
     *
     * @param refreshToken the current refresh token
     */
    public refresh(refreshToken: string): Promise<AqaraTokens> {
        const intent = 'config.auth.refreshToken';
        return this.enqueue(async () =>
            this.take(await this.send<AqaraTokens>(intent, { refreshToken }, false), intent),
        );
    }

    private async take(tokens: AqaraTokens | null, intent: string): Promise<AqaraTokens> {
        if (!tokens?.accessToken || !tokens.refreshToken) {
            throw new AqaraError(-1, intent, 'answer has no tokens');
        }
        // runs inside the queue, so the tokens are stored before the next request is sent
        await this.onTokens?.(tokens);
        this.accessToken = tokens.accessToken;
        return tokens;
    }

    /** All devices of the account. */
    public devices(): Promise<AqaraDevice[]> {
        return this.pages<AqaraDevice>('query.device.info', {});
    }

    /**
     * The description of all resources of a model.
     *
     * @param model model of a device, for example lumi.motion.agl001
     */
    public async resourceInfo(model: string): Promise<AqaraResourceInfo[]> {
        return (await this.call<AqaraResourceInfo[] | null>('query.resource.info', { model })) ?? [];
    }

    /**
     * The current values of all resources of the given devices.
     *
     * @param dids ids of the devices
     */
    public async resourceValues(dids: string[]): Promise<AqaraResourceValue[]> {
        const all: AqaraResourceValue[] = [];
        for (let i = 0; i < dids.length; i += VALUE_BATCH) {
            const resources = dids.slice(i, i + VALUE_BATCH).map(subjectId => ({ subjectId }));
            all.push(...((await this.call<AqaraResourceValue[] | null>('query.resource.value', { resources })) ?? []));
        }
        return all;
    }

    /**
     * Writes one resource of a device.
     *
     * @param did id of the device
     * @param resourceId id of the resource
     * @param value the new value as text
     */
    public async writeResource(did: string, resourceId: string, value: string): Promise<void> {
        await this.call('write.resource.device', [{ subjectId: did, resources: [{ resourceId, value }] }]);
    }

    /** All scenes of the account. */
    public scenes(): Promise<AqaraScene[]> {
        return this.pages<AqaraScene>('query.scene.listByPositionId', {});
    }

    /**
     * Starts a scene.
     *
     * @param sceneId id of the scene
     */
    public async runScene(sceneId: string): Promise<void> {
        await this.call('config.scene.run', { sceneId });
    }

    /** All automations of the account. */
    public linkages(): Promise<AqaraLinkage[]> {
        return this.pages<AqaraLinkage>('query.linkage.listByPositionId', {});
    }

    /**
     * Switches an automation on or off.
     *
     * @param linkageId id of the automation
     * @param enable true to switch it on
     */
    public async enableLinkage(linkageId: string, enable: boolean): Promise<void> {
        await this.call('config.linkage.enable', { linkageId, enable: enable ? 1 : 0 });
    }
}
