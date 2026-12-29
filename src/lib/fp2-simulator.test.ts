/*
 * Ping-pong of Fp2Client with a simulated FP2 over real sockets on 127.0.0.1. The simulator behaves as measured at the
 * real sensor. TLS is not simulated here: the client gets a request function that uses node:http instead of node:https.
 */
import { expect } from 'chai';
import {
    createServer,
    request as httpRequest,
    type IncomingHttpHeaders,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import {
    FP2_STATUS_ALREADY_COUPLED,
    FP2_STATUS_BAD_TOKEN,
    Fp2Client,
    Fp2Error,
    type Fp2Stream,
    type RequestLike,
} from './fp2-local';

const SERIAL = '54EF44AABBCC';
const START = 1798584000000;

class Fp2Simulator {
    public port = 0;
    /** paths of the requests, in the order they arrived */
    public readonly requests: string[] = [];
    /** true: /info is not answered, as the sensor does it with unknown paths */
    public mute = false;
    private readonly seen: { path: string; headers: IncomingHttpHeaders }[] = [];
    private readonly server: Server;
    private readonly sockets = new Set<Socket>();
    private readonly open = new Set<ServerResponse>();
    private readonly values: Record<string, string> = {
        '14.49.85': '3',
        '0.4.85': '0',
        '3.51.85': '1',
        '3.1.85': '1',
        '3.2.85': '0',
    };
    private token = '';
    private handedOut = 0;
    private clock = START;
    private eventId = 0;

    private constructor() {
        this.server = createServer((req, res) => this.handle(req, res));
        this.server.on('connection', (socket: Socket) => {
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
        });
    }

    public static async start(): Promise<Fp2Simulator> {
        const sim = new Fp2Simulator();
        await new Promise<void>(resolve => sim.server.listen(0, '127.0.0.1', resolve));
        sim.port = (sim.server.address() as AddressInfo).port;
        return sim;
    }

    /** number of open event streams */
    public get streams(): number {
        return this.open.size;
    }

    /** number of open TCP connections */
    public get connections(): number {
        return this.sockets.size;
    }

    public headersOf(path: string): IncomingHttpHeaders | undefined {
        return this.seen.find(entry => entry.path === path)?.headers;
    }

    /**
     * Changes one value and sends the event to all open streams.
     *
     * @param resourceId resource id
     * @param value new value
     * @returns the time of the event
     */
    public set(resourceId: string, value: string): number {
        return this.setMany({ [resourceId]: value });
    }

    /**
     * Changes several values in one event.
     *
     * @param changes resource id -> new value
     * @returns the time of the event
     */
    public setMany(changes: Record<string, string>): number {
        Object.assign(this.values, changes);
        const time = ++this.clock;
        const data = JSON.stringify({ ...changes, time });
        const event = `event: message\ndata: ${data}\nid:${++this.eventId}\nretry:5\n\n`;
        for (const res of this.open) {
            res.write(event);
        }
        return time;
    }

    /** Destroys the connections of the streams. */
    public dropStreams(): void {
        for (const res of this.open) {
            res.socket?.destroy();
        }
    }

    /** Ends the streams cleanly. */
    public endStreams(): void {
        for (const res of this.open) {
            res.end();
        }
    }

    public async close(): Promise<void> {
        const closed = new Promise<void>(resolve => this.server.close(() => resolve()));
        for (const socket of this.sockets) {
            socket.destroy();
        }
        await closed;
    }

    private handle(req: IncomingMessage, res: ServerResponse): void {
        const path = req.url ?? '';
        this.requests.push(path);
        this.seen.push({ path, headers: req.headers });
        const authorized = this.token !== '' && req.headers.authorization === `Bearer ${this.token}`;
        // the status without a body; the answer is never ended, so the connection stays open
        const refuse = (status: number): void => {
            res.writeHead(status);
            res.flushHeaders();
        };
        const json = (data: Record<string, unknown>): void => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        };
        if (path === '/info') {
            if (!this.mute) {
                json({
                    serialNumber: SERIAL,
                    label: 'Aqara-FP2',
                    manufacturerName: 'Aqara',
                    modelName: 'lumi.motion.agl001',
                    deviceType: 'Presence Sensor',
                    firmwareVersion: '0.0.1',
                    time: this.clock,
                });
            }
        } else if (path === '/authcode') {
            if (this.token) {
                refuse(403);
            } else {
                this.token = `SimulatorToken${++this.handedOut}`.padEnd(32, 'x');
                json({ token: this.token, time: this.clock });
            }
        } else if (path === '/attr' || path === '/remove' || path === '/status') {
            if (!authorized) {
                refuse(401);
            } else if (path === '/attr') {
                json({ ...this.values, time: this.clock });
            } else if (path === '/remove') {
                this.token = '';
                json({});
            } else {
                this.stream(req, res);
            }
        }
        // anything else, "/" too, is never answered
    }

    private stream(req: IncomingMessage, res: ServerResponse): void {
        const keepAlive = req.headers.connection?.toLowerCase() === 'keep-alive';
        res.writeHead(200, {
            'Content-Type': 'text/event-stream;charset=utf-8',
            Connection: keepAlive ? 'keep-alive' : 'close',
        });
        res.flushHeaders();
        this.open.add(res);
        res.on('close', () => this.open.delete(res));
        if (!keepAlive) {
            // the sensor ends the stream shortly after, without a word and cleanly
            setTimeout(() => res.end(), 5);
        }
    }
}

// The TLS options are left out; everything else goes to the simulator as the client set it.
const viaHttp: RequestLike = ({ host, port, path, method, headers, timeout, agent }) =>
    httpRequest({ host, port, path, method, headers, timeout, agent });

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function until(condition: () => boolean, ms = 500): Promise<void> {
    const end = Date.now() + ms;
    while (!condition()) {
        if (Date.now() > end) {
            throw new Error(`condition not reached within ${ms} ms: ${condition.toString()}`);
        }
        await sleep(2);
    }
}

/**
 * The Fp2Error a promise rejects with; fails if it resolves or takes longer than the limit.
 *
 * @param promise the request
 * @param ms upper bound
 */
async function failure(promise: Promise<unknown>, ms = 500): Promise<Fp2Error> {
    let outcome: { error: unknown } | undefined;
    promise.then(
        () => (outcome = { error: undefined }),
        (error: unknown) => (outcome = { error }),
    );
    await until(() => outcome !== undefined, ms);
    expect(outcome?.error).to.be.instanceOf(Fp2Error);
    return outcome?.error as Fp2Error;
}

interface Listener {
    stream: Fp2Stream;
    events: { values: Record<string, string>; time: number }[];
    closed: (Error | undefined)[];
}

describe('Fp2Client against a simulated FP2', () => {
    let sim: Fp2Simulator;
    let streams: Fp2Stream[];

    beforeEach(async () => {
        sim = await Fp2Simulator.start();
        streams = [];
    });

    afterEach(async () => {
        streams.forEach(stream => stream.close());
        await sim.close();
    });

    const connect = (timeout = 1000, request: RequestLike = viaHttp): Fp2Client =>
        new Fp2Client('127.0.0.1', { port: sim.port, timeout, request });

    const listen = (client: Fp2Client, token: string): Listener => {
        const events: Listener['events'] = [];
        const closed: Listener['closed'] = [];
        const stream = client.listen(
            token,
            (values, time) => events.push({ values, time }),
            error => closed.push(error),
        );
        streams.push(stream);
        return { stream, events, closed };
    };

    /** A coupled client with one stream that the simulator has accepted. */
    const coupled = async (): Promise<Listener & { client: Fp2Client; token: string }> => {
        const client = connect();
        const token = await client.requestToken();
        const listener = listen(client, token);
        await until(() => sim.streams === 1);
        return { client, token, ...listener };
    };

    it('runs info, token, values and events in the order of the adapter', async () => {
        const client = connect();
        expect(await client.info()).to.deep.equal({
            serialNumber: SERIAL,
            label: 'Aqara-FP2',
            modelName: 'lumi.motion.agl001',
            firmwareVersion: '0.0.1',
        });
        const token = await client.requestToken();
        expect(token).to.have.length(32);
        expect(await client.attributes(token)).to.deep.equal({
            '14.49.85': '3',
            '0.4.85': '0',
            '3.51.85': '1',
            '3.1.85': '1',
            '3.2.85': '0',
        });
        const { events, closed } = listen(client, token);
        await until(() => sim.streams === 1);

        const first = sim.set('3.1.85', '0');
        await until(() => events.length === 1);
        const times = [sim.set('3.1.85', '1'), sim.set('0.4.85', '42'), sim.setMany({ '3.1.85': '0', '3.2.85': '1' })];
        await until(() => events.length === 4);

        expect(events).to.deep.equal([
            { values: { '3.1.85': '0' }, time: first },
            { values: { '3.1.85': '1' }, time: times[0] },
            { values: { '0.4.85': '42' }, time: times[1] },
            { values: { '3.1.85': '0', '3.2.85': '1' }, time: times[2] },
        ]);
        expect(closed).to.deep.equal([]);
        expect(sim.requests).to.deep.equal(['/info', '/authcode', '/attr', '/status']);
    });

    it('keeps a silent stream open longer than the timeout of the requests', async () => {
        const client = connect(100);
        const { events, closed } = listen(client, await client.requestToken());
        await until(() => sim.streams === 1);
        await sleep(250);
        sim.set('3.1.85', '0');
        await until(() => events.length === 1);
        expect(closed).to.deep.equal([]);
    });

    it('gets 403 for a second token at once and closes the connection the sensor leaves open', async () => {
        const client = connect(5000);
        await client.requestToken();
        const error = await failure(client.requestToken());
        expect(error.status).to.equal(FP2_STATUS_ALREADY_COUPLED);
        await until(() => sim.connections === 0);
    });

    it('gets 401 at once for a wrong token, from attributes() and from listen()', async () => {
        const client = connect(5000);
        await client.requestToken();
        const error = await failure(client.attributes('wrong'));
        expect(error.status).to.equal(FP2_STATUS_BAD_TOKEN);
        const { events, closed } = listen(client, 'wrong');
        await until(() => closed.length === 1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
        expect((closed[0] as Fp2Error).status).to.equal(FP2_STATUS_BAD_TOKEN);
        expect(events).to.deep.equal([]);
        await until(() => sim.connections === 0);
    });

    it('gets a new token after release(), and the old one is rejected', async () => {
        const client = connect();
        const old = await client.requestToken();
        await client.release(old);
        expect((await failure(client.attributes(old))).status).to.equal(FP2_STATUS_BAD_TOKEN);
        const token = await client.requestToken();
        expect(token).to.have.length(32).and.not.equal(old);
        expect(await client.attributes(token)).to.include({ '14.49.85': '3' });
        expect((await failure(client.release(old))).status).to.equal(FP2_STATUS_BAD_TOKEN);
    });

    it('reports a dropped stream once, with an error', async () => {
        const { closed } = await coupled();
        sim.dropStreams();
        await until(() => closed.length > 0);
        await sleep(20);
        expect(closed).to.have.length(1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
        expect((closed[0] as Fp2Error).status).to.equal(-1);
    });

    it('reports a stream the sensor ends once, without an error', async () => {
        const { closed } = await coupled();
        sim.endStreams();
        await until(() => closed.length > 0);
        await until(() => sim.connections === 0);
        await sleep(20);
        expect(closed).to.deep.equal([undefined]);
    });

    it('does not report a stream that was closed by close()', async () => {
        const { stream, closed, events } = await coupled();
        stream.close();
        await until(() => sim.streams === 0 && sim.connections === 0);
        sim.set('3.1.85', '0');
        await sleep(20);
        expect(closed).to.deep.equal([]);
        expect(events).to.deep.equal([]);
    });

    it('reconnects as the adapter does: values() catches up, a new stream brings later changes', async () => {
        const { client, token, closed } = await coupled();
        sim.dropStreams();
        await until(() => closed.length === 1 && sim.streams === 0);
        sim.set('3.1.85', '0');
        expect(await client.attributes(token)).to.include({ '3.1.85': '0' });
        const again = listen(client, token);
        await until(() => sim.streams === 1);
        const time = sim.set('3.1.85', '1');
        await until(() => again.events.length === 1);
        expect(again.events).to.deep.equal([{ values: { '3.1.85': '1' }, time }]);
        expect(again.closed).to.deep.equal([]);
    });

    it('ends a request the sensor never answers with status -1', async () => {
        sim.mute = true;
        const error = await failure(connect(150).info());
        expect(error.status).to.equal(-1);
        expect(error.message).to.include('timeout');
        await until(() => sim.connections === 0);
    });

    it('sends the same event to two streams', async () => {
        const first = await coupled();
        const second = listen(first.client, first.token);
        await until(() => sim.streams === 2);
        const time = sim.set('3.2.85', '1');
        await until(() => first.events.length === 1 && second.events.length === 1);
        const expected = [{ values: { '3.2.85': '1' }, time }];
        expect(first.events).to.deep.equal(expected);
        expect(second.events).to.deep.equal(expected);
    });

    it('asks for the stream with "Connection: keep-alive"', async () => {
        await coupled();
        expect(sim.headersOf('/status')?.connection).to.equal('keep-alive');
    });

    it('would lose the stream at once without that header', async () => {
        const withoutKeepAlive: RequestLike = options => {
            const headers = { ...options.headers };
            delete headers.Connection;
            return viaHttp({ ...options, headers });
        };
        const client = connect(1000, withoutKeepAlive);
        const { closed } = listen(client, await client.requestToken());
        await until(() => closed.length > 0);
        expect(closed).to.deep.equal([undefined]);
        expect(sim.headersOf('/status')?.connection).to.equal('close');
    });
});
