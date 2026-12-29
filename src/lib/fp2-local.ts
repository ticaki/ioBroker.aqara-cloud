/*
 * Client for the local interface of the presence sensor Aqara FP2 (built in for SmartThings) and the search for
 * the sensors by mDNS. Only modules of Node are used. Nothing in here logs; error texts never contain the token.
 */
import { createSocket } from 'node:dgram';
import { request as httpsRequest } from 'node:https';
import { StringDecoder } from 'node:string_decoder';

/*
 * Root certificate "Aqara Life CA" that signs the certificate of the sensors (CN=*.aqaralife.kr).
 * Source: https://github.com/SmartThingsCommunity/SmartThingsEdgeDrivers,
 * drivers/Aqara/aqara-presence-sensor/src/selfSignedRootByAqaraLife.crt, licensed under Apache-2.0.
 */
export const AQARA_LIFE_CA = `-----BEGIN CERTIFICATE-----
MIIDRjCCAi6gAwIBAgIBATANBgkqhkiG9w0BAQsFADA6MQswCQYDVQQGEwJLUjET
MBEGA1UECgwKQXFhcmEgTGlmZTEWMBQGA1UEAwwNQXFhcmEgTGlmZSBDQTAgFw0y
NDA1MjAwNjEyMjFaGA8yMTI0MDQyNjA2MTIyMVowOjELMAkGA1UEBhMCS1IxEzAR
BgNVBAoMCkFxYXJhIExpZmUxFjAUBgNVBAMMDUFxYXJhIExpZmUgQ0EwggEiMA0G
CSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQC6rq5QcW/3saXs+gaRaqmR87KcABnW
7gNhjAodBJzv8TNCxUyXAP+xwSnCKsHoW4I3koA0Cze0FJ/f9u7exuyLr8cF0Sjv
k5EeRD4AQ81OeacS79D3bxgUs7WrU//WJo8HIyrs0qdVNv9p2kDzFuY1Jw0+CEir
SDAA8wpyxKylQhPQalEQIn44WlB9JAIifIK+oRq389JZjWutFXL+TvR/uSOjjLqO
A0bsRV9SFjmXg3YViPI6z09qwQb+CI2qV+6B+5EdB8YSF8SxA6z5p7FTCi+IcEr1
fGvfopOZAg9KWk+a8p5GyLCh0cl50XlsBxrJyfP5xX1yjkFHvuIL3lNDAgMBAAGj
VTBTMBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0OBBYEFNFpFOdYz0nxQDLDbl1X
fk530i/jMAsGA1UdDwQEAwIBBjARBglghkgBhvhCAQEEBAMCAAcwDQYJKoZIhvcN
AQELBQADggEBAKn6/oIfP0EOA8aMo65OZEta8MGwsUm7dNgtG8WkHjeU/y6XZm52
I/LuYDtXIxaIXj2jspz5GLUxE12PMIkJZVwaDb4g0kACm3X5JKO09W7G9zTn/Jwp
UxpbaHVLfoNUNdQr7Ye3hBtcIcdgH569QGuQVIkDSI3bxEBDgL4v5vZLeqPQV4Il
PnsyuLMxyARpYmj0vYqbSm8brbpTlyeQbOOtgb+sYygDIoSSjmB4Ihk1sm9l+9oP
xPc5vrFx9C/88sweX9/wUzMdTAiGYaXd/w8YDoVEAtQui7oTDKpINnU9gZ481ERr
u9qH5VTGcSDqTc9QdYCf2wqYwKmbkWpUR8g=
-----END CERTIFICATE-----
`;

/** Answer of /authcode once the sensor has handed out its token; only /remove or a reset of the sensor cures it. */
export const FP2_STATUS_ALREADY_COUPLED = 403;
/** The token is missing or wrong. */
export const FP2_STATUS_BAD_TOKEN = 401;

/** A failed request to the sensor. */
export class Fp2Error extends Error {
    /**
     * @param status HTTP status, or -1: not reachable, timeout or an answer that is not the expected JSON
     * @param path path of the request
     * @param detail what went wrong, without secrets
     */
    public constructor(
        public readonly status: number,
        path: string,
        detail: string,
    ) {
        super(`FP2 error at ${path}: ${detail}`);
        this.name = 'Fp2Error';
    }
}

export interface Fp2Info {
    /** the MAC address: 12 hex digits in upper case */
    serialNumber: string;
    label: string;
    modelName: string;
    firmwareVersion: string;
}

export interface Fp2Found {
    /** the MAC address: 12 hex digits in upper case */
    serialNumber: string;
    ip: string;
    port: number;
}

export interface Fp2Stream {
    /** Ends the stream; onClose is not called then. */
    close(): void;
}

/** What the client passes to https.request. */
export interface Fp2RequestOptions {
    host: string;
    port: number;
    path: string;
    method: 'GET';
    headers: Record<string, string>;
    /** ms without traffic, counted from the start of the connection */
    timeout: number;
    ca: string;
    rejectUnauthorized: true;
    checkServerIdentity: () => undefined;
    agent: false;
}

/** The part of http.ClientRequest the client uses. */
export interface ClientRequestLike {
    on(event: string, listener: (...args: any[]) => void): unknown;
    setTimeout(ms: number): unknown;
    end(): unknown;
    destroy(): unknown;
}

/** The part of http.IncomingMessage the client uses; "data" brings a Buffer or a string. */
export interface ResponseLike {
    statusCode?: number;
    on(event: string, listener: (...args: any[]) => void): unknown;
}

/** The part of a net.Socket the client uses. */
interface SocketLike {
    setKeepAlive?(enable: boolean, initialDelay: number): unknown;
}

export type RequestLike = (options: Fp2RequestOptions) => ClientRequestLike;

export interface Fp2Options {
    /** ms until the headers of the answer must be there, default 8000 */
    timeout?: number;
    /** default 443 */
    port?: number;
    /** replaces https.request in tests */
    request?: RequestLike;
}

type Values = Record<string, string>;

/**
 * The cloud id of the device that has this serial number: "lumi1." + lower case.
 *
 * @param serialNumber serial number as /info and mDNS report it
 */
export function fp2Did(serialNumber: string): string {
    return `lumi1.${serialNumber.toLowerCase()}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Splits an answer of the sensor into the values as text and the time in ms (0 if there is none).
function toValues(data: Record<string, unknown>): { values: Values; time: number } {
    const values: Values = {};
    let time = 0;
    for (const [key, value] of Object.entries(data)) {
        if (key === 'time') {
            const ms = Number(value);
            time = Number.isFinite(ms) ? ms : 0;
        } else if (typeof value === 'string') {
            values[key] = value;
        } else if (typeof value === 'number' || typeof value === 'boolean') {
            values[key] = String(value);
        }
    }
    return { values, time };
}

/**
 * Builds a parser for a stream of server-sent events. The returned function takes the chunks as they arrive,
 * wherever they are cut, and calls onData with the joined data lines of each complete event.
 *
 * @param onData called once per event that has data
 */
export function sseParser(onData: (data: string) => void): (chunk: Buffer | string) => void {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    let data: string[] = [];
    return chunk => {
        rest += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        // a "\r" at the end waits for the next chunk, which may start with the "\n" that belongs to it
        const held = rest.endsWith('\r') ? '\r' : '';
        const lines = (held ? rest.slice(0, -1) : rest).split(/\r\n|\n|\r/);
        rest = (lines.pop() ?? '') + held;
        for (const line of lines) {
            if (line === '') {
                if (data.length > 0) {
                    const text = data.join('\n');
                    data = [];
                    onData(text);
                }
            } else if (line.startsWith('data:')) {
                data.push(line.slice(line.charAt(5) === ' ' ? 6 : 5));
            }
            // comments (":"), event, id and retry are not needed
        }
    };
}

const STREAM = 'text/event-stream';

/** Talks to one sensor. */
export class Fp2Client {
    private readonly timeout: number;
    private readonly port: number;
    private readonly request: RequestLike;

    /**
     * @param ip address of the sensor
     * @param options timeout, port and the replacement of https.request
     */
    public constructor(
        private readonly ip: string,
        options: Fp2Options = {},
    ) {
        this.timeout = options.timeout ?? 8000;
        this.port = options.port ?? 443;
        this.request = options.request ?? (o => httpsRequest(o));
    }

    private open(path: string, token: string | undefined, accept: string): ClientRequestLike {
        const headers: Record<string, string> = { Accept: accept, 'Content-Type': 'application/json' };
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        if (accept === STREAM) {
            // without an agent Node sends "Connection: close", and the sensor then ends the stream at once
            headers.Connection = 'keep-alive';
        }
        return this.request({
            host: this.ip,
            port: this.port,
            path,
            method: 'GET',
            headers,
            timeout: this.timeout,
            ca: AQARA_LIFE_CA,
            rejectUnauthorized: true,
            // the certificate is made out to *.aqaralife.kr, the sensor is addressed by its IP
            checkServerIdentity: () => undefined,
            agent: false,
        });
    }

    /**
     * Sends one request and resolves with the body.
     *
     * @param path path of the request
     * @param token token of the sensor, if the path needs one
     * @param headersOnly true: resolves with '' as soon as a status 2xx is there
     */
    private get(path: string, token?: string, headersOnly = false): Promise<string> {
        return new Promise<string>((resolve, reject) => {
            let done = false;
            let req: ClientRequestLike;
            const finish = (error?: Fp2Error, body = ''): void => {
                if (done) {
                    return;
                }
                done = true;
                // the sensor keeps the connection open, above all after 401 and 403
                req?.destroy();
                if (error) {
                    reject(error);
                } else {
                    resolve(body);
                }
            };
            try {
                req = this.open(path, token, 'application/json');
            } catch {
                finish(new Fp2Error(-1, path, 'sensor not reachable'));
                return;
            }
            req.on('timeout', () => finish(new Fp2Error(-1, path, 'timeout')));
            // the error of the request names address and port at most, never the headers; it is left out anyway
            req.on('error', () => finish(new Fp2Error(-1, path, 'sensor not reachable')));
            req.on('close', () => finish(new Fp2Error(-1, path, 'connection lost')));
            req.on('response', (res: ResponseLike) => {
                const status = res.statusCode ?? 0;
                if (status < 200 || status > 299) {
                    finish(new Fp2Error(status, path, `HTTP ${status}`));
                    return;
                }
                if (headersOnly) {
                    finish();
                    return;
                }
                const decoder = new StringDecoder('utf8');
                let body = '';
                res.on('data', (chunk: Buffer | string) => {
                    body += typeof chunk === 'string' ? chunk : decoder.write(chunk);
                });
                res.on('end', () => finish(undefined, body + decoder.end()));
                res.on('error', () => finish(new Fp2Error(-1, path, 'connection lost')));
            });
            req.end();
        });
    }

    private async json(path: string, token?: string): Promise<Record<string, unknown>> {
        const body = await this.get(path, token);
        let data: unknown;
        try {
            data = JSON.parse(body);
        } catch {
            data = undefined;
        }
        if (!isObject(data)) {
            throw new Fp2Error(-1, path, 'answer is not JSON');
        }
        return data;
    }

    /** What the sensor tells about itself; needs no token. */
    public async info(): Promise<Fp2Info> {
        const data = await this.json('/info');
        if (typeof data.serialNumber !== 'string' || !data.serialNumber) {
            throw new Fp2Error(-1, '/info', 'answer has no serial number');
        }
        const text = (value: unknown): string => (typeof value === 'string' ? value : '');
        return {
            serialNumber: data.serialNumber.toUpperCase(),
            label: text(data.label),
            modelName: text(data.modelName),
            firmwareVersion: text(data.firmwareVersion),
        };
    }

    /**
     * Asks the sensor for its token. The sensor hands it out once; later it answers 403
     * (FP2_STATUS_ALREADY_COUPLED) until release() was called or the sensor was reset.
     */
    public async requestToken(): Promise<string> {
        const data = await this.json('/authcode');
        if (typeof data.token !== 'string' || !data.token) {
            throw new Fp2Error(-1, '/authcode', 'answer has no token');
        }
        return data.token;
    }

    /**
     * Gives the token back, so that the sensor hands out a new one. Any status 2xx counts as success.
     *
     * @param token token of the sensor
     */
    public async release(token: string): Promise<void> {
        await this.get('/remove', token, true);
    }

    /**
     * The current values of the sensor: resource id -> value as text, without the field "time".
     *
     * @param token token of the sensor
     */
    public async attributes(token: string): Promise<Record<string, string>> {
        return toValues(await this.json('/attr', token)).values;
    }

    /**
     * Opens the stream of events. It may be silent for hours, so it has no timeout once the headers are there.
     *
     * @param token token of the sensor
     * @param onValues called per event with the values (without "time") and the time in ms or 0
     * @param onClose called exactly once when the stream ends: with an error (Fp2Error with the status if the
     *   sensor refuses) or without one if the sensor closed it. Not called after close().
     * @param onOpen called once when the sensor accepted the stream. Values read after that cannot miss a change:
     *   whatever changes from then on comes as an event.
     */
    public listen(
        token: string,
        onValues: (values: Record<string, string>, time: number) => void,
        onClose: (error?: Error) => void,
        onOpen?: () => void,
    ): Fp2Stream {
        const path = '/status';
        let done = false;
        let req: ClientRequestLike | undefined;
        const finish = (error?: Error): void => {
            if (done) {
                return;
            }
            done = true;
            req?.destroy();
            onClose(error);
        };
        const stream: Fp2Stream = {
            close: () => {
                done = true;
                req?.destroy();
            },
        };
        try {
            req = this.open(path, token, STREAM);
        } catch {
            // not from inside this call: the caller has no stream yet
            void Promise.resolve().then(() => finish(new Fp2Error(-1, path, 'sensor not reachable')));
            return stream;
        }
        const request = req;
        request.on('socket', (socket: SocketLike) => {
            // lets a sensor that vanished without a word be noticed
            socket.setKeepAlive?.(true, 30_000);
        });
        request.on('timeout', () => finish(new Fp2Error(-1, path, 'timeout')));
        request.on('error', () => finish(new Fp2Error(-1, path, 'sensor not reachable')));
        request.on('close', () => finish(new Fp2Error(-1, path, 'connection lost')));
        request.on('response', (res: ResponseLike) => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status > 299) {
                finish(new Fp2Error(status, path, `HTTP ${status}`));
                return;
            }
            request.setTimeout(0);
            onOpen?.();
            const parse = sseParser(text => {
                let data: unknown;
                try {
                    data = JSON.parse(text);
                } catch {
                    return;
                }
                if (isObject(data)) {
                    const { values, time } = toValues(data);
                    onValues(values, time);
                }
            });
            res.on('data', (chunk: Buffer | string) => {
                if (!done) {
                    parse(chunk);
                }
            });
            res.on('end', () => finish());
            res.on('error', () => finish(new Fp2Error(-1, path, 'connection lost')));
        });
        request.end();
        return stream;
    }
}

const MDNS_GROUP = '224.0.0.251';
const MDNS_PORT = 5353;
const SERVICE = '_aqara-fp2._tcp.local';
const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;

/** The part of dgram.Socket the search uses. A failed bind is reported by the event "error" or thrown. */
export interface DgramLike {
    on(event: string, listener: (...args: any[]) => void): unknown;
    bind(port: number): unknown;
    addMembership(group: string): unknown;
    send(message: Buffer, port: number, address: string): unknown;
    close(): unknown;
}

/** One resource record of a DNS answer; name and target in lower case. */
export interface DnsRecord {
    name: string;
    type: number;
    ttl: number;
    /** PTR: the name pointed to; SRV: the host */
    target?: string;
    /** SRV */
    port?: number;
    /** TXT: key in lower case -> value */
    txt?: Record<string, string>;
    /** A */
    ip?: string;
}

/**
 * Builds the mDNS query: one PTR question for the service of the FP2.
 */
export function buildQuery(): Buffer {
    const parts: Buffer[] = [Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
    for (const label of '_Aqara-FP2._tcp.local'.split('.')) {
        parts.push(Buffer.from([label.length]), Buffer.from(label, 'ascii'));
    }
    parts.push(Buffer.from([0, 0, TYPE_PTR, 0, 1]));
    return Buffer.concat(parts);
}

// Reads a name that may be compressed; throws on a broken packet.
function readName(packet: Buffer, start: number): { name: string; next: number } {
    const labels: string[] = [];
    let offset = start;
    let next = -1;
    for (let hops = 0; hops < 128; hops++) {
        const length = packet.readUInt8(offset);
        if (length === 0) {
            return { name: labels.join('.').toLowerCase(), next: next < 0 ? offset + 1 : next };
        }
        if ((length & 0xc0) === 0xc0) {
            if (next < 0) {
                next = offset + 2;
            }
            offset = packet.readUInt16BE(offset) & 0x3fff;
        } else if (length > 63 || offset + 1 + length > packet.length) {
            throw new RangeError('broken name');
        } else {
            labels.push(packet.toString('utf8', offset + 1, offset + 1 + length));
            offset += 1 + length;
        }
    }
    // pointers that form a loop end here
    throw new RangeError('name too long');
}

/**
 * Reads the records of a DNS answer that the search needs (PTR, SRV, TXT, A).
 *
 * @param packet the UDP payload
 * @returns the records, or an empty list for a query or a broken packet
 */
export function parseAnswer(packet: Buffer): DnsRecord[] {
    try {
        if ((packet.readUInt16BE(2) & 0x8000) === 0) {
            return [];
        }
        const questions = packet.readUInt16BE(4);
        const count = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
        let offset = 12;
        for (let i = 0; i < questions; i++) {
            offset = readName(packet, offset).next + 4;
        }
        const records: DnsRecord[] = [];
        for (let i = 0; i < count; i++) {
            const { name, next } = readName(packet, offset);
            const type = packet.readUInt16BE(next);
            const ttl = packet.readUInt32BE(next + 4);
            const length = packet.readUInt16BE(next + 8);
            const data = next + 10;
            offset = data + length;
            if (offset > packet.length) {
                throw new RangeError('broken record');
            }
            if (type === TYPE_PTR) {
                records.push({ name, type, ttl, target: readName(packet, data).name });
            } else if (type === TYPE_SRV) {
                const port = packet.readUInt16BE(data + 4);
                records.push({ name, type, ttl, port, target: readName(packet, data + 6).name });
            } else if (type === TYPE_A && length === 4) {
                records.push({ name, type, ttl, ip: Array.from(packet.subarray(data, offset)).join('.') });
            } else if (type === TYPE_TXT) {
                const txt: Record<string, string> = {};
                for (let at = data; at < offset;) {
                    const size = packet.readUInt8(at);
                    if (at + 1 + size > offset) {
                        throw new RangeError('broken text');
                    }
                    const entry = packet.toString('utf8', at + 1, at + 1 + size);
                    const cut = entry.indexOf('=');
                    if (cut > 0) {
                        txt[entry.slice(0, cut).toLowerCase()] = entry.slice(cut + 1);
                    }
                    at += 1 + size;
                }
                records.push({ name, type, ttl, txt });
            }
        }
        return records;
    } catch {
        return [];
    }
}

/** Collects the records of all answers and puts the sensors together at the end. */
class Findings {
    private readonly instances = new Set<string>();
    private readonly services = new Map<string, { host: string; port: number }>();
    private readonly texts = new Map<string, Record<string, string>>();
    /** host -> address; own: the host itself said so, which beats the cache of another host */
    private readonly hosts = new Map<string, { ip: string; own: boolean }>();

    public add(packet: Buffer, sender: string): void {
        for (const record of parseAnswer(packet)) {
            if (record.ttl === 0) {
                // a goodbye
                continue;
            }
            const ours = record.name.endsWith(`.${SERVICE}`);
            if (record.type === TYPE_PTR && record.name === SERVICE && record.target) {
                this.instances.add(record.target);
            } else if (record.type === TYPE_SRV && ours && record.target && record.port) {
                this.instances.add(record.name);
                this.services.set(record.name, { host: record.target, port: record.port });
            } else if (record.type === TYPE_TXT && ours && record.txt) {
                this.texts.set(record.name, record.txt);
            } else if (record.type === TYPE_A && record.ip) {
                const own = record.ip === sender;
                if (own || !this.hosts.get(record.name)?.own) {
                    this.hosts.set(record.name, { ip: record.ip, own });
                }
            }
        }
    }

    public result(): Fp2Found[] {
        const found = new Map<string, Fp2Found>();
        for (const instance of this.instances) {
            const service = this.services.get(instance);
            const ip = service && this.hosts.get(service.host)?.ip;
            const txt = this.texts.get(instance) ?? {};
            const serialNumber = (txt.serialnumber || (txt.mac ?? '').replace(/[^0-9a-f]/gi, '')).toUpperCase();
            if (service && ip && serialNumber && !found.has(serialNumber)) {
                found.set(serialNumber, { serialNumber, ip, port: service.port });
            }
        }
        return [...found.values()];
    }
}

function closeQuietly(socket: DgramLike): void {
    try {
        socket.close();
    } catch {
        // was never open
    }
}

// Binds a socket; resolves with false if that fails. The socket keeps a listener for later errors.
function bind(socket: DgramLike, port: number, group?: string): Promise<boolean> {
    return new Promise<boolean>(resolve => {
        // without a listener an error of the socket would end the process
        socket.on('error', () => resolve(false));
        socket.on('listening', () => {
            try {
                if (group) {
                    socket.addMembership(group);
                }
                resolve(true);
            } catch {
                resolve(false);
            }
        });
        try {
            socket.bind(port);
        } catch {
            resolve(false);
        }
    });
}

/**
 * Asks the local network for FP2 sensors by mDNS and resolves after `waitMs` with what answered (may be empty).
 * Never rejects: without a usable socket the result is empty.
 *
 * @param waitMs how long to wait for answers, in ms
 * @param deps what the search needs from outside
 * @param deps.delay waits the given time; the adapter passes its own delay, which ends with the adapter
 * @param deps.socket replaces dgram.createSocket in tests
 */
export async function discoverFp2(
    waitMs: number,
    deps: { delay: (ms: number) => Promise<void>; socket?: () => DgramLike },
): Promise<Fp2Found[]> {
    const create = deps.socket ?? ((): DgramLike => createSocket({ type: 'udp4', reuseAddr: true }));
    let socket: DgramLike | undefined;
    try {
        // on the port of mDNS the answers arrive by multicast, as do those to the questions of other hosts
        socket = create();
        if (!(await bind(socket, MDNS_PORT, MDNS_GROUP))) {
            closeQuietly(socket);
            socket = undefined;
            // port taken or no multicast: from any other port the sensors answer directly to the sender
            socket = create();
            if (!(await bind(socket, 0))) {
                closeQuietly(socket);
                return [];
            }
        }
    } catch {
        if (socket) {
            closeQuietly(socket);
        }
        return [];
    }
    const findings = new Findings();
    try {
        socket.on('message', (message: Buffer, sender?: { address?: string }) => {
            findings.add(message, sender?.address ?? '');
        });
        const query = buildQuery();
        const ask = (): void => {
            try {
                socket.send(query, MDNS_PORT, MDNS_GROUP);
            } catch {
                // no route for multicast; answers to the questions of others may still come in
            }
        };
        // asked twice, a single UDP packet gets lost easily in a wireless network
        const first = Math.floor(waitMs / 3);
        ask();
        await deps.delay(first);
        ask();
        await deps.delay(waitMs - first);
    } catch {
        // the delay was cancelled: the adapter is stopping
    } finally {
        closeQuietly(socket);
    }
    return findings.result();
}
