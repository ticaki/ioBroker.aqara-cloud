/*
 * ioBroker.aqara-cloud: devices, scenes and automations of the Aqara cloud (Aqara Open API v3)
 */
import * as utils from '@iobroker/adapter-core';
import { createHash } from 'node:crypto';
import 'source-map-support/register';
import {
    AqaraApi,
    AqaraError,
    CODES_ACCESS_TOKEN,
    CODES_REFRESH_TOKEN,
    CODE_BAD_SIGN,
    CODE_TOO_MANY,
    REGIONS,
    type AqaraDevice,
    type AqaraKeys,
    type AqaraResourceInfo,
    type AqaraTokens,
} from './lib/aqara-api';
import {
    mapResource,
    resourceStateId,
    safeId,
    safeIds,
    toCloudValue,
    toStateValue,
    type ResourceMapping,
} from './lib/resources';

/** Holds the encrypted tokens in its native part and shows when the access token expires. */
const SESSION_ID = 'info.tokenExpires';
/** Devices, scenes and automations are read again after this time; the limits of the cloud are tight. */
const STRUCTURE_MS = 30 * 60_000;
/** Aqara counts every request against a monthly and a lifetime allowance, so the default is a slow poll. */
const DEFAULT_POLL_S = 300;
const MIN_POLL_S = 10;
/** The refresh token is valid this long after the access token expired (documentation of Aqara). */
const REFRESH_VALID_MS = 30 * 24 * 3_600_000;
/**
 * With polling switched off the tokens are renewed this long before the refresh token expires. With an access token
 * of 7 days that is 29 days after the login, so one request a month keeps it.
 */
const IDLE_MARGIN_MS = 8 * 24 * 3_600_000;
/** With polling switched off the adapter looks this often whether the tokens are due; that costs no request. */
const IDLE_CHECK_MS = 3_600_000;
const MAX_POLL_S = 86_400;
const MAX_WAIT_MS = 3_600_000;
/** The button refresh is ignored if the last reading of everything is younger than this. */
const MIN_REFRESH_MS = 10_000;
/** An object is deleted when the cloud did not list its thing this many times in a row. */
const CLEANUP_AFTER = 3;
/** Codes of the cloud that mean: this account or project may not list that. */
const CODES_NO_PERMISSION = [403, 707, 708, 709, 756, 2008, 2013, 2014];
/** Codes of the cloud that mean wrong keys, wrong region or a project that is not approved. */
const CODES_KEYS = [CODE_BAD_SIGN, 107, 2002];
/** Codes of the cloud for a wrong or expired authorization code. */
const CODES_AUTH_CODE = [811, 816, 820, 2003];
const TOKEN_CODES = [...CODES_ACCESS_TOKEN, ...CODES_REFRESH_TOKEN];

interface Session {
    accessToken: string;
    refreshToken: string;
    obtainedAt: number;
    expiresAt: number;
}

type Target =
    | { kind: 'scene'; sceneId: string }
    | { kind: 'linkage'; linkageId: string }
    | { kind: 'resource'; did: string; resourceId: string; mapping: ResourceMapping };

interface Reply {
    result?: string;
    error?: string;
    /** fills the %s of the text in the settings */
    args?: string[];
}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

class AqaraCloud extends utils.Adapter {
    private api: AqaraApi | undefined;
    private session: Session | undefined;
    private timer: ioBroker.Timeout | undefined;
    private pollMs = DEFAULT_POLL_S * 1000;
    private backoff = 1;
    private busy = false;
    private again = false;
    private unloaded = false;
    private cloudOk = false;
    private structureDue = 0;
    private cleanupDue = false;
    private renewing: Promise<void> | undefined;
    private loginAt = 0;
    private structureAt = 0;
    private readonly warned = new Set<string>();
    /** how often in a row the cloud did not list the thing of an object */
    private readonly missing = new Map<string, number>();
    /** the part of the object id for every device, by the id of the cloud */
    private deviceIds = new Map<string, string>();
    private lastProblem = '';
    private devices: AqaraDevice[] = [];
    /** descriptions of the resources by model and resource id */
    private readonly models = new Map<string, Map<string, AqaraResourceInfo>>();
    /** what a writable state of this adapter stands for, by its id without namespace */
    private readonly targets = new Map<string, Target>();
    /** all ids below devices, scenes and automations that belong to something the cloud still has */
    private known = new Set<string>();
    /** last written value by state id, to write changes only */
    private readonly written = new Map<string, string>();
    /** objects that were written in this run and what they looked like */
    private readonly objects = new Map<string, string>();

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'aqara-cloud' });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    private async onReady(): Promise<void> {
        await this.setState('info.connection', false, true);
        await this.writeObject(SESSION_ID, {
            type: 'state',
            common: {
                name: 'Access token expires',
                type: 'number',
                role: 'date',
                read: true,
                write: false,
            },
            native: {},
        });
        await this.writeObject('refresh', {
            type: 'state',
            common: {
                name: 'Read devices, scenes and automations again',
                type: 'boolean',
                role: 'button',
                read: false,
                write: true,
            },
            native: {},
        });
        for (const [id, name] of [
            ['devices', 'Devices'],
            ['scenes', 'Scenes'],
            ['automations', 'Automations'],
        ]) {
            await this.writeObject(id, { type: 'folder', common: { name }, native: {} });
        }

        const seconds = Number(this.config.pollInterval);
        const raw: unknown = this.config.pollInterval;
        if (raw === 0 || raw === '0') {
            // 0 switches polling off: everything is read once now and when the button refresh is pressed
            this.pollMs = 0;
        } else {
            const valid = Number.isFinite(seconds) && seconds > 0;
            this.pollMs = (valid ? Math.min(Math.max(seconds, MIN_POLL_S), MAX_POLL_S) : DEFAULT_POLL_S) * 1000;
        }

        const keys = this.keysOf(this.config);
        if (!keys) {
            this.log.warn('App ID, Key ID or App Key is missing: open the settings of the instance');
            return;
        }
        this.api = this.createApi(keys);
        await this.loadSession(keys);
        await this.subscribeStatesAsync('*');
        // the tokens may come from a login with settings that were not saved yet, so the state is written here
        await this.setState(SESSION_ID, this.session?.expiresAt ?? null, true);
        if (!this.session) {
            this.log.warn('Not logged in: request a code in the settings of the instance and connect');
            return;
        }
        this.api.accessToken = this.session.accessToken;
        if (this.pollMs === 0) {
            this.log.info(
                'Polling is switched off (interval 0): everything is read once now and when "refresh" is pressed; ' +
                    'the login is renewed every 29 days',
            );
        }
        this.runTick();
    }

    private keysOf(data: Record<string, unknown>): AqaraKeys | undefined {
        const keys = {
            region: clean(data.region),
            appId: clean(data.appId),
            keyId: clean(data.keyId),
            appKey: clean(data.appKey),
        };
        return REGIONS[keys.region] && keys.appId && keys.keyId && keys.appKey ? keys : undefined;
    }

    private sameKeys(keys: AqaraKeys): boolean {
        return JSON.stringify(this.keysOf(this.config)) === JSON.stringify(keys);
    }

    private createApi(keys: AqaraKeys): AqaraApi {
        return new AqaraApi(keys, {
            delay: ms => this.delay(ms),
            onTokens: tokens => this.saveSession(keys, tokens),
        });
    }

    // ---------------------------------------------------------------- session

    /**
     * The tokens are stored per set of keys: a login with unsaved settings must not overwrite the running one.
     *
     * @param keys region, App ID and Key ID tell the sets apart
     */
    private slot(keys: AqaraKeys): string {
        return createHash('sha1').update(`${keys.region}|${keys.appId}|${keys.keyId}`).digest('hex').slice(0, 16);
    }

    private async loadSession(keys: AqaraKeys): Promise<void> {
        try {
            const object = await this.getObjectAsync(SESSION_ID);
            const stored: unknown = object?.native?.sessions?.[this.slot(keys)];
            if (typeof stored !== 'string' || !stored) {
                return;
            }
            const session = JSON.parse(this.decrypt(stored)) as Partial<Session>;
            if (session.accessToken && session.refreshToken && session.expiresAt && session.obtainedAt) {
                this.session = session as Session;
            }
        } catch (e) {
            this.log.warn(`The stored login cannot be read: ${text(e)}`);
        }
    }

    /**
     * Stores new tokens. Runs before the cloud gets the next request, because the old tokens are invalid already.
     *
     * @param keys the keys the tokens were requested with
     * @param tokens the answer of the cloud
     */
    private async saveSession(keys: AqaraKeys, tokens: AqaraTokens): Promise<void> {
        const now = Date.now();
        const seconds = Number(tokens.expiresIn);
        const session: Session = {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            obtainedAt: now,
            expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000,
        };
        // tokens from unsaved settings are stored, but used only after the restart that saving causes
        const running = this.sameKeys(keys);
        if (running) {
            this.session = session;
        }
        try {
            const sessions = { [this.slot(keys)]: this.encrypt(JSON.stringify(session)) };
            await this.extendObject(SESSION_ID, { native: { sessions } });
            if (running) {
                await this.setState(SESSION_ID, session.expiresAt, true);
            }
        } catch (e) {
            this.log.error(`The new tokens cannot be stored, a new login is needed after a restart: ${text(e)}`);
        }
    }

    private async dropSession(): Promise<void> {
        this.session = undefined;
        if (this.api) {
            this.api.accessToken = '';
        }
        this.log.error('The login is no longer valid: request a new code in the settings of the instance and connect');
        try {
            const keys = this.keysOf(this.config);
            if (keys) {
                await this.extendObject(SESSION_ID, { native: { sessions: { [this.slot(keys)]: '' } } });
            }
            await this.setState(SESSION_ID, null, true);
            await this.setConnected(false);
        } catch (e) {
            this.log.warn(`The state of the login cannot be written: ${text(e)}`);
        }
    }

    /** Gets new tokens; several callers share one request. */
    private renew(): Promise<void> {
        const api = this.api;
        const session = this.session;
        if (!api || !session) {
            return Promise.reject(new AqaraError(-1, 'config.auth.refreshToken', 'not logged in'));
        }
        this.renewing ??= api
            .refresh(session.refreshToken)
            .then(() => this.log.debug('Got new tokens'))
            .finally(() => {
                this.renewing = undefined;
            });
        return this.renewing;
    }

    /**
     * Runs an action and repeats it once with new tokens if the cloud rejects the access token.
     *
     * @param action the calls to the cloud
     */
    private async withToken<T>(action: () => Promise<T>): Promise<T> {
        try {
            return await action();
        } catch (e) {
            if (!(e instanceof AqaraError) || !CODES_ACCESS_TOKEN.includes(e.code) || !this.session) {
                throw e;
            }
            await this.renew();
            return action();
        }
    }

    /**
     * Tells whether an error means that only a new login helps, and drops the login then.
     *
     * @param e the error of a call
     * @param since when the failed action started; a login after that is not touched
     */
    private async loginLost(e: unknown, since: number): Promise<boolean> {
        if (!(e instanceof AqaraError) || !TOKEN_CODES.includes(e.code)) {
            return false;
        }
        // a token error that survived the renewal, or the renewal itself was rejected
        if (this.session && this.loginAt <= since) {
            await this.dropSession();
        }
        return true;
    }

    // ---------------------------------------------------------------- polling

    /**
     * Starts one round with the cloud, or notes that another one is wanted while one is running.
     *
     * @param read false if only the tokens are to be looked after, as polling is switched off
     */
    private runTick(read = true): void {
        if (this.busy) {
            this.again ||= read;
            return;
        }
        this.clearTimeout(this.timer);
        this.timer = undefined;
        this.busy = true;
        this.tick(read)
            .catch(e => this.log.error(`Reading from the cloud failed unexpectedly: ${text(e)}`))
            .finally(() => {
                this.busy = false;
                if (this.unloaded || !this.session) {
                    return;
                }
                if (this.again) {
                    this.again = false;
                    this.runTick();
                    return;
                }
                if (this.pollMs === 0) {
                    this.timer = this.setTimeout(() => this.runTick(false), IDLE_CHECK_MS);
                    return;
                }
                const wait = Math.min(this.pollMs * this.backoff, Math.max(this.pollMs, MAX_WAIT_MS));
                this.timer = this.setTimeout(() => this.runTick(), wait);
            });
    }

    private async tick(read: boolean): Promise<void> {
        const session = this.session;
        if (!this.api || !session) {
            return;
        }
        const since = Date.now();
        try {
            // While polling: renew at half of the lifetime, so a few failed attempts do not cost the login.
            // Without polling: well before the refresh token expires is enough to keep the login.
            const half = session.obtainedAt + (session.expiresAt - session.obtainedAt) / 2;
            const idle = session.expiresAt + REFRESH_VALID_MS - IDLE_MARGIN_MS;
            const due = this.pollMs === 0 ? Math.max(idle, half) : half;
            if (Date.now() > due) {
                await this.renew().catch(e => {
                    if (e instanceof AqaraError && TOKEN_CODES.includes(e.code)) {
                        throw e;
                    }
                    this.log.debug(`Renewing the tokens failed, next attempt with the next poll: ${text(e)}`);
                });
            }
            if (!read) {
                return;
            }
            await this.withToken(async () => {
                if (Date.now() >= this.structureDue) {
                    await this.readStructure();
                }
                await this.readValues();
            });
            this.backoff = 1;
            this.problem('');
            await this.setConnected(true);
        } catch (e) {
            if (this.unloaded || (await this.loginLost(e, since))) {
                return;
            }
            if (e instanceof AqaraError && e.code === CODE_TOO_MANY) {
                this.backoff = Math.min(this.backoff * 2, 64);
            }
            this.problem(text(e));
            await this.setConnected(false);
        }
    }

    /**
     * Logs a problem once as a warning and its repetitions as debug.
     *
     * @param problem the text, empty when everything works again
     */
    private problem(problem: string): void {
        if (problem && problem !== this.lastProblem) {
            this.log.warn(`Reading from the cloud failed: ${problem}`);
        } else if (problem) {
            this.log.debug(`Reading from the cloud failed again: ${problem}`);
        } else if (this.lastProblem) {
            this.log.info('Reading from the cloud works again');
        }
        this.lastProblem = problem;
    }

    private async setConnected(connected: boolean): Promise<void> {
        if (this.cloudOk !== connected) {
            this.cloudOk = connected;
            await this.setState('info.connection', connected, true);
        }
    }

    /**
     * Runs a call the adapter can live without: the answer "no permission" is logged and skipped, every other
     * error counts as a failed reading.
     *
     * @param what name of the things for the log
     * @param action the call
     */
    private async optional<T>(what: string, action: () => Promise<T[]>): Promise<T[] | undefined> {
        try {
            return await action();
        } catch (e) {
            if (!(e instanceof AqaraError) || !CODES_NO_PERMISSION.includes(e.code)) {
                throw e;
            }
            this.log.debug(`The cloud does not list the ${what}: ${e.message}`);
            return undefined;
        }
    }

    private async readStructure(): Promise<void> {
        const api = this.api!;
        const devices = await api.devices();
        for (const model of new Set(devices.map(device => device.model))) {
            if (!this.models.has(model)) {
                const infos = (await this.optional(`resources of ${model}`, () => api.resourceInfo(model))) ?? [];
                this.models.set(model, new Map(infos.map(info => [info.resourceId, info])));
                this.log.debug(`${model} has ${infos.length} resources`);
            }
        }
        const scenes = await this.optional('scenes', () => api.scenes());
        const linkages = await this.optional('automations', () => api.linkages());

        const known = new Set<string>();
        const dids = new Set(devices.map(device => device.did));
        this.deviceIds = safeIds(devices.map(device => device.did));
        const sceneIds = safeIds((scenes ?? []).map(scene => scene.sceneId));
        const linkageIds = safeIds((linkages ?? []).map(linkage => linkage.linkageId));
        for (const [id, target] of this.targets) {
            const stays =
                target.kind === 'resource' ? dids.has(target.did) : target.kind === 'scene' ? !scenes : !linkages;
            if (stays) {
                known.add(id);
            } else {
                this.targets.delete(id);
            }
        }

        for (const device of devices) {
            const base = this.deviceBase(device.did);
            await this.writeObject(base, {
                type: 'device',
                common: {
                    name: device.deviceName || device.model,
                    statusStates: { offlineId: `${this.namespace}.${base}.unreach` },
                },
                native: { did: device.did, model: device.model, parentDid: device.parentDid },
            });
            await this.writeFixed(
                `${base}.unreach`,
                'Not reachable',
                'boolean',
                'indicator.maintenance.unreach',
                device.state !== 1,
            );
            await this.writeFixed(`${base}.model`, 'Model', 'string', 'info.model', device.model);
            await this.writeFixed(
                `${base}.firmware`,
                'Firmware',
                'string',
                'info.firmware',
                device.firmwareVersion ?? '',
            );
            known.add(`${base}.unreach`).add(`${base}.model`).add(`${base}.firmware`);
        }

        for (const scene of scenes ?? []) {
            const id = `scenes.${sceneIds.get(scene.sceneId)}`;
            await this.writeObject(id, {
                type: 'state',
                common: {
                    name: scene.name || scene.sceneId,
                    type: 'boolean',
                    role: 'button',
                    read: false,
                    write: true,
                },
                native: { sceneId: scene.sceneId },
            });
            this.targets.set(id, { kind: 'scene', sceneId: scene.sceneId });
            known.add(id);
        }

        for (const linkage of linkages ?? []) {
            const base = `automations.${linkageIds.get(linkage.linkageId)}`;
            const id = `${base}.enabled`;
            await this.writeObject(base, {
                type: 'channel',
                common: { name: linkage.name || linkage.linkageId },
                native: { linkageId: linkage.linkageId },
            });
            await this.writeObject(id, {
                type: 'state',
                common: { name: 'Enabled', type: 'boolean', role: 'switch.enable', read: true, write: true },
                native: { linkageId: linkage.linkageId },
            });
            await this.writeValue(id, linkage.enable === 1);
            this.targets.set(id, { kind: 'linkage', linkageId: linkage.linkageId });
            known.add(id);
        }

        this.devices = devices;
        this.known = known;
        this.structureAt = Date.now();
        this.structureDue = this.structureAt + STRUCTURE_MS;
        // objects of things the cloud no longer has are removed once the values are read;
        // a list the cloud refused must not empty its folder
        this.cleanupDue = true;
        this.cleanupSkip = [...(scenes ? [] : ['scenes.']), ...(linkages ? [] : ['automations.'])];
        this.log.debug(
            `Found ${devices.length} devices, ${scenes?.length ?? 0} scenes and ${linkages?.length ?? 0} automations`,
        );
    }

    private cleanupSkip: string[] = [];

    private deviceBase(did: string): string {
        return `devices.${this.deviceIds.get(did) ?? safeId(did)}`;
    }

    private async readValues(): Promise<void> {
        const api = this.api!;
        const models = new Map(this.devices.map(device => [device.did, device.model]));
        const values = await api.resourceValues(this.devices.map(device => device.did));
        for (const value of values) {
            const model = models.get(value.subjectId);
            if (model === undefined || typeof value.value !== 'string') {
                continue;
            }
            const info = this.models.get(model)?.get(value.resourceId);
            const id = await this.resourceState(value.subjectId, value.resourceId, info, value.value);
            const target = this.targets.get(id);
            if (target?.kind !== 'resource') {
                continue;
            }
            let val = toStateValue(target.mapping, value.value);
            if (val === null && value.value !== '' && target.mapping.kind !== 'string') {
                // the type was guessed from an earlier value and does not fit this one: show the text
                const { name, desc } = target.mapping.common;
                const common: ioBroker.StateCommon = { name, type: 'string', role: 'text', read: true, write: false };
                if (desc !== undefined) {
                    common.desc = desc;
                }
                target.mapping = { kind: 'string', common };
                await this.writeResourceObject(id, common, { did: target.did, resourceId: target.resourceId });
                val = value.value;
            }
            await this.writeValue(id, val, value.timeStamp, value.value);
        }
        if (!this.cleanupDue) {
            return;
        }
        if (this.config.allResources) {
            for (const device of this.devices) {
                for (const info of this.models.get(device.model)?.values() ?? []) {
                    await this.resourceState(device.did, info.resourceId, info);
                }
            }
        }
        this.cleanupDue = false;
        await this.cleanup();
    }

    /**
     * Makes sure the state of a resource exists and returns its id.
     *
     * @param did id of the device
     * @param resourceId id of the resource
     * @param info description of the resource, if the cloud has one
     * @param sample a current value, helps to find the type
     */
    private async resourceState(
        did: string,
        resourceId: string,
        info: AqaraResourceInfo | undefined,
        sample?: string,
    ): Promise<string> {
        const id = `${this.deviceBase(did)}.${resourceStateId(resourceId)}`;
        if (!this.targets.has(id)) {
            const mapping = mapResource(resourceId, info, sample);
            await this.writeResourceObject(id, mapping.common, { did, resourceId });
            this.targets.set(id, { kind: 'resource', did, resourceId, mapping });
            this.known.add(id);
        }
        return id;
    }

    /**
     * Writes the object of a resource. Normally through extendObject. That only adds and overwrites, so limits,
     * states, unit or description of an older run would stay: a button would keep the states of an enum, and an enum
     * that lost a value would keep it. Overwriting a key that is gone with null is no way out: the controller
     * compares every value with a min or max that is not undefined, and null counts as 0 there. In that case the
     * object is read and written back at once in its final form, with nothing in between that waits.
     *
     * @param id id without namespace
     * @param common what the state looks like now
     * @param native ids of the device and the resource
     */
    private async writeResourceObject(
        id: string,
        common: ioBroker.StateCommon,
        native: Record<string, string>,
    ): Promise<void> {
        const wanted: ioBroker.PartialObject = { type: 'state', common, native };
        const object = await this.getObjectAsync(id);
        const stale =
            object?.type === 'state'
                ? (['states', 'min', 'max', 'unit', 'desc'] as const).filter(
                      key =>
                          object.common[key] !== undefined &&
                          (common[key] === undefined ||
                              (key === 'states' && JSON.stringify(object.common[key]) !== JSON.stringify(common[key]))),
                  )
                : [];
        if (object?.type !== 'state' || stale.length === 0) {
            await this.writeObject(id, wanted);
            return;
        }
        for (const key of stale) {
            delete object.common[key];
        }
        // everything the adapter does not describe, custom settings included, stays as it was read
        Object.assign(object.common, common);
        Object.assign(object.native, native);
        await this.setObject(id, object);
        this.objects.set(id, JSON.stringify(wanted));
    }

    /**
     * Deletes objects of devices, scenes and automations the cloud no longer has: not at once, but when they were
     * missing in several readings in a row.
     */
    private async cleanup(): Promise<void> {
        const prefix = `${this.namespace}.`;
        const range = { startkey: prefix, endkey: `${prefix}\u9999` };
        const mine = (id: string): boolean =>
            ['devices.', 'scenes.', 'automations.'].some(folder => id.startsWith(folder)) &&
            !this.cleanupSkip.some(folder => id.startsWith(folder));
        // states of a device that still exists stay, even if the cloud has no value for them at the moment
        const alive = this.devices.map(device => `${this.deviceBase(device.did)}.`);
        const kept: string[] = [];
        const seen = new Set<string>();
        // a single list that came back short must not cost the objects their rooms, functions and aliases
        const longGone = (id: string): boolean => {
            seen.add(id);
            const count = (this.missing.get(id) ?? 0) + 1;
            this.missing.set(id, count);
            return count >= CLEANUP_AFTER;
        };
        const states = await this.getObjectViewAsync('system', 'state', range);
        for (const row of states.rows) {
            const id = row.id.slice(prefix.length);
            if (!mine(id) || this.known.has(id) || alive.some(device => id.startsWith(device))) {
                continue;
            }
            const custom = row.value?.common?.custom;
            if (custom && Object.keys(custom).length > 0) {
                kept.push(id);
                if (!this.warned.has(id)) {
                    this.warned.add(id);
                    this.log.warn(`${id} is gone in the cloud but has custom settings, so the object stays`);
                }
                continue;
            }
            if (!longGone(id)) {
                kept.push(id);
                continue;
            }
            await this.delObjectAsync(id);
            this.objects.delete(id);
            this.written.delete(id);
        }
        const used = [...this.known, ...kept];
        for (const type of ['channel', 'device'] as const) {
            const parents = await this.getObjectViewAsync('system', type, range);
            for (const row of parents.rows) {
                const id = row.id.slice(prefix.length);
                const gone = !alive.includes(`${id}.`) && !used.some(child => child.startsWith(`${id}.`));
                if (mine(id) && gone && longGone(id)) {
                    await this.delObjectAsync(id, { recursive: true });
                    this.objects.delete(id);
                }
            }
        }
        for (const id of this.missing.keys()) {
            if (!seen.has(id)) {
                this.missing.delete(id);
            }
        }
    }

    // ---------------------------------------------------------------- objects

    /**
     * Writes an object once per run, and again only when it changed.
     *
     * @param id id without namespace
     * @param object type, common and native
     */
    private async writeObject(id: string, object: ioBroker.PartialObject): Promise<void> {
        const json = JSON.stringify(object);
        if (this.objects.get(id) !== json) {
            await this.extendObject(id, object);
            this.objects.set(id, json);
        }
    }

    private async writeFixed(
        id: string,
        name: string,
        type: 'boolean' | 'string',
        role: string,
        value: boolean | string,
    ): Promise<void> {
        await this.writeObject(id, {
            type: 'state',
            common: { name, type, role, read: true, write: false },
            native: {},
        });
        await this.writeValue(id, value);
    }

    /**
     * Writes a value if it differs from the last one written.
     *
     * @param id id without namespace
     * @param val the value
     * @param ts time of the value in ms, if the cloud names one
     * @param raw the text of the cloud, compared instead of the value if given
     */
    private async writeValue(id: string, val: ioBroker.StateValue, ts?: number, raw?: string): Promise<void> {
        const key = `${ts ?? ''}|${raw ?? String(val)}`;
        if (this.written.get(id) === key) {
            return;
        }
        await this.setState(id, ts && ts > 0 ? { val, ack: true, ts } : { val, ack: true });
        this.written.set(id, key);
    }

    // ---------------------------------------------------------------- commands

    private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
        if (!state || state.ack || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        const own = id.slice(this.namespace.length + 1);
        const since = Date.now();
        this.command(own, state).catch(async e => {
            this.log.warn(`${own} could not be set: ${text(e)}`);
            // the next poll writes the value of the cloud over the rejected one
            this.written.delete(own);
            if (own.startsWith('automations.')) {
                // automations are only read with the structure, so that is read again with the next poll
                this.structureDue = 0;
            }
            try {
                await this.loginLost(e, since);
            } catch (inner) {
                this.log.warn(`The state of the login cannot be written: ${text(inner)}`);
            }
        });
    }

    private async command(id: string, state: ioBroker.State): Promise<void> {
        if (id === 'refresh') {
            if (!state.val) {
                return;
            }
            await this.setState(id, true, true);
            if (Date.now() - this.structureAt < MIN_REFRESH_MS) {
                this.log.debug('Everything was read a moment ago, refresh is ignored');
            } else if (this.session) {
                this.structureDue = 0;
                this.runTick();
            }
            return;
        }
        const api = this.api;
        if (!api || !this.session) {
            throw new Error('not logged in');
        }
        const target = this.targets.get(id);
        if (!target) {
            // folders, read-only states of the adapter, or the cloud was not read yet
            throw new Error('nothing of the cloud is known for this state at the moment');
        }
        if (target.kind === 'scene') {
            if (state.val) {
                await this.withToken(() => api.runScene(target.sceneId));
                await this.setState(id, true, true);
            }
            return;
        }
        if (target.kind === 'linkage') {
            const enable = !!state.val;
            await this.withToken(() => api.enableLinkage(target.linkageId, enable));
            this.written.delete(id);
            await this.setState(id, enable, true);
            return;
        }
        if (!target.mapping.common.write) {
            throw new Error('the resource is read-only');
        }
        if (target.mapping.common.role === 'button' && !state.val) {
            return;
        }
        const value = toCloudValue(target.mapping, state.val);
        if (value === undefined) {
            throw new Error('the value does not fit the resource');
        }
        await this.withToken(() => api.writeResource(target.did, target.resourceId, value));
        // the cloud took the value; whether the device followed shows the next poll
        this.written.delete(id);
        await this.setState(id, state.val, true);
    }

    // ---------------------------------------------------------------- messages of the settings

    private onMessage(obj: ioBroker.Message): void {
        if (!obj?.callback) {
            return;
        }
        this.answer(obj)
            .catch((e): Reply => this.replyOf(e))
            .then(reply => this.sendTo(obj.from, obj.command, reply, obj.callback))
            .catch(e => this.log.warn(`The settings could not be answered: ${text(e)}`));
    }

    private replyOf(e: unknown): Reply {
        if (!(e instanceof AqaraError)) {
            this.log.warn(`A request of the settings failed: ${text(e)}`);
            return { error: 'cloudError', args: ['?'] };
        }
        if (e.code < 0) {
            return { error: 'notReachable' };
        }
        if (CODES_KEYS.includes(e.code)) {
            return { error: 'keysInvalid' };
        }
        if (CODES_AUTH_CODE.includes(e.code)) {
            return { error: 'codeInvalid' };
        }
        this.log.warn(`A request of the settings failed: ${e.message}`);
        return { error: 'cloudError', args: [String(e.code)] };
    }

    private async answer(obj: ioBroker.Message): Promise<Reply> {
        const data: Record<string, unknown> =
            obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : {};
        const keys = this.keysOf(data);
        if (!keys) {
            return { error: 'missingKeys' };
        }
        const account = clean(data.account);
        // with the running keys the requests share the queue of the poll, so a renewal cannot cross the login
        const api = this.api && this.sameKeys(keys) ? this.api : this.createApi(keys);
        switch (obj.command) {
            case 'checkKeys':
                return (await api.keysAreValid()) ? { result: 'keysValid' } : { error: 'keysInvalid' };
            case 'requestCode':
                if (!account) {
                    return { error: 'missingAccount' };
                }
                await api.requestAuthCode(account);
                return { result: 'codeRequested' };
            case 'login': {
                const authCode = clean(data.authCode);
                if (!account) {
                    return { error: 'missingAccount' };
                }
                if (!authCode) {
                    return { error: 'missingCode' };
                }
                // saveSession stores the tokens and takes them over if they belong to the running settings
                await api.login(account, authCode);
                if (api !== this.api || !this.session) {
                    return { result: 'loggedInSave' };
                }
                this.loginAt = Date.now();
                this.structureDue = 0;
                this.runTick();
                return { result: 'loggedIn' };
            }
            default:
                return { error: 'cloudError', args: ['?'] };
        }
    }

    private onUnload(callback: () => void): void {
        try {
            this.unloaded = true;
            this.clearTimeout(this.timer);
            this.api?.stop();
            // nobody else resets the state if the adapter does not run under the controller
            this.setState('info.connection', false, true).catch(() => undefined);
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new AqaraCloud(options);
} else {
    // otherwise start the instance directly
    (() => new AqaraCloud())();
}
