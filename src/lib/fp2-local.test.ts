import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import {
    AQARA_LIFE_CA,
    FP2_STATUS_ALREADY_COUPLED,
    FP2_STATUS_BAD_TOKEN,
    Fp2Client,
    Fp2Error,
    buildQuery,
    discoverFp2,
    fp2Did,
    parseAnswer,
    sseParser,
    type DgramLike,
    type Fp2RequestOptions,
} from './fp2-local';

const TOKEN = 'SecretTokenSecretTokenSecretToke';

class FakeRequest extends EventEmitter {
    public destroyed = 0;
    public ended = false;
    public timeouts: number[] = [];
    public constructor(public readonly options: Fp2RequestOptions) {
        super();
    }
    public setTimeout(ms: number): void {
        this.timeouts.push(ms);
    }
    public end(): void {
        this.ended = true;
    }
    public destroy(): void {
        this.destroyed++;
    }
    /**
     * Lets the headers of an answer arrive.
     *
     * @param statusCode HTTP status
     */
    public respond(statusCode: number): EventEmitter {
        const res = Object.assign(new EventEmitter(), { statusCode });
        this.emit('response', res);
        return res;
    }
    /**
     * Lets a complete answer arrive.
     *
     * @param statusCode HTTP status
     * @param body the body, cut into two chunks
     */
    public answer(statusCode: number, body: string): void {
        const res = this.respond(statusCode);
        const all = Buffer.from(body);
        const cut = Math.floor(all.length / 2);
        res.emit('data', all.subarray(0, cut));
        res.emit('data', all.subarray(cut));
        res.emit('end');
    }
}

/**
 * Builds a client whose requests end up in a list instead of the network.
 */
function fake(): { client: Fp2Client; sent: FakeRequest[] } {
    const sent: FakeRequest[] = [];
    const client = new Fp2Client('192.0.2.10', {
        timeout: 1234,
        request: options => {
            const req = new FakeRequest(options);
            sent.push(req);
            return req;
        },
    });
    return { client, sent };
}

const INFO =
    '{"serialNumber":"54EF44AABBCC","label":"Aqara-FP2","manufacturerName":"Aqara","modelName":"lumi.motion.agl001",' +
    '"deviceType":"Presence Sensor","firmwareVersion":"0.0.1","time":1798584436212}';

describe('fp2Did', () => {
    it('is lumi1. and the serial number in lower case', () => {
        expect(fp2Did('54EF44AABBCC')).to.equal('lumi1.54ef44aabbcc');
    });
});

describe('Fp2Client requests', () => {
    it('reads /info without a token and checks the certificate against the root of Aqara', async () => {
        const { client, sent } = fake();
        const info = client.info();
        expect(sent).to.have.length(1);
        const o = sent[0].options;
        expect(o).to.include({ host: '192.0.2.10', port: 443, path: '/info', method: 'GET', timeout: 1234 });
        expect(o).to.include({ ca: AQARA_LIFE_CA, rejectUnauthorized: true, agent: false });
        expect(o.checkServerIdentity()).to.equal(undefined);
        expect(o.headers).to.deep.equal({ Accept: 'application/json', 'Content-Type': 'application/json' });
        expect(sent[0].ended).to.equal(true);
        sent[0].answer(200, INFO);
        expect(await info).to.deep.equal({
            serialNumber: '54EF44AABBCC',
            label: 'Aqara-FP2',
            modelName: 'lumi.motion.agl001',
            firmwareVersion: '0.0.1',
        });
        expect(sent[0].destroyed).to.be.greaterThan(0);
    });

    it('uses the given port', () => {
        const sent: Fp2RequestOptions[] = [];
        const client = new Fp2Client('192.0.2.10', {
            port: 8443,
            request: options => {
                sent.push(options);
                return new FakeRequest(options);
            },
        });
        void client.info().catch(() => undefined);
        expect(sent[0]).to.include({ port: 8443, timeout: 8000 });
    });

    it('takes /info without a serial number as an error', async () => {
        const { client, sent } = fake();
        const info = client.info().catch(e => e);
        sent[0].answer(200, '{"label":"Aqara-FP2"}');
        expect((await info).status).to.equal(-1);
    });

    it('returns the token of /authcode', async () => {
        const { client, sent } = fake();
        const token = client.requestToken();
        expect(sent[0].options.path).to.equal('/authcode');
        expect(sent[0].options.headers).to.not.have.property('Authorization');
        sent[0].answer(200, JSON.stringify({ token: TOKEN, time: 1798584436212 }));
        expect(await token).to.equal(TOKEN);
    });

    it('ends at once with 403 although the sensor leaves the connection open', async () => {
        const { client, sent } = fake();
        const token = client.requestToken().catch(e => e);
        // only the headers arrive: no data, no end, no close
        sent[0].respond(403);
        const error = await token;
        expect(error).to.be.instanceOf(Fp2Error);
        expect(error.status).to.equal(FP2_STATUS_ALREADY_COUPLED);
        expect(sent[0].destroyed).to.be.greaterThan(0);
    });

    it('takes /authcode without a token as an error', async () => {
        const { client, sent } = fake();
        const token = client.requestToken().catch(e => e);
        sent[0].answer(200, '{"time":1}');
        expect((await token).status).to.equal(-1);
    });

    it('reads the values with the token and leaves the time out', async () => {
        const { client, sent } = fake();
        const values = client.attributes(TOKEN);
        expect(sent[0].options.path).to.equal('/attr');
        expect(sent[0].options.headers.Authorization).to.equal(`Bearer ${TOKEN}`);
        sent[0].answer(200, '{"14.49.85":"3","0.4.85":0,"3.51.85":"1","3.1.85":true,"x":null,"time":1798584000016}');
        expect(await values).to.deep.equal({ '14.49.85': '3', '0.4.85': '0', '3.51.85': '1', '3.1.85': 'true' });
    });

    it('puts together a character that is cut by the chunks', async () => {
        const { client, sent } = fake();
        const info = client.info();
        const res = sent[0].respond(200);
        const body = Buffer.from('{"serialNumber":"54ef44aabbcc","label":"Büro"}');
        const cut = body.indexOf(0xc3) + 1;
        res.emit('data', body.subarray(0, cut));
        res.emit('data', body.subarray(cut));
        res.emit('end');
        expect(await info).to.include({ serialNumber: '54EF44AABBCC', label: 'Büro' });
    });

    it('ends at once with 401 for a wrong token, without the token in the text', async () => {
        const { client, sent } = fake();
        const values = client.attributes(TOKEN).catch(e => e);
        sent[0].respond(401);
        const error = await values;
        expect(error).to.be.instanceOf(Fp2Error);
        expect(error.status).to.equal(FP2_STATUS_BAD_TOKEN);
        expect(error.message).to.include('/attr').and.not.include(TOKEN);
        expect(sent[0].destroyed).to.be.greaterThan(0);
    });

    it('reports a timeout with status -1 and destroys the request', async () => {
        const { client, sent } = fake();
        const info = client.info().catch(e => e);
        sent[0].emit('timeout');
        const error = await info;
        expect(error).to.be.instanceOf(Fp2Error);
        expect(error.status).to.equal(-1);
        expect(error.message).to.include('timeout');
        expect(sent[0].destroyed).to.be.greaterThan(0);
    });

    it('reports a failed connection with status -1 and hides the text of the error', async () => {
        const { client, sent } = fake();
        const values = client.attributes(TOKEN).catch(e => e);
        sent[0].emit('error', new Error(`connect ECONNREFUSED ${TOKEN}`));
        const error = await values;
        expect(error.status).to.equal(-1);
        expect(error.message).to.not.include(TOKEN);
    });

    it('reports a connection that ends in the middle of the body', async () => {
        const { client, sent } = fake();
        const info = client.info().catch(e => e);
        const res = sent[0].respond(200);
        res.emit('data', '{"serialNu');
        sent[0].emit('close');
        expect((await info).status).to.equal(-1);
    });

    it('reports a request function that throws', async () => {
        const client = new Fp2Client('192.0.2.10', {
            request: () => {
                throw new Error('bad address');
            },
        });
        expect((await client.info().catch(e => e)).status).to.equal(-1);
    });

    it('reports an answer that is not JSON with status -1', async () => {
        for (const body of ['<html>', '', '[1]', '"text"']) {
            const { client, sent } = fake();
            const info = client.info().catch(e => e);
            sent[0].answer(200, body);
            const error = await info;
            expect(error).to.be.instanceOf(Fp2Error);
            expect(error.status).to.equal(-1);
        }
    });

    it('releases the token: any 2xx is a success, even without a body or an end', async () => {
        const { client, sent } = fake();
        const released = client.release(TOKEN);
        expect(sent[0].options.path).to.equal('/remove');
        expect(sent[0].options.headers.Authorization).to.equal(`Bearer ${TOKEN}`);
        sent[0].respond(204);
        await released;
        expect(sent[0].destroyed).to.be.greaterThan(0);
    });

    it('fails to release with a wrong token', async () => {
        const { client, sent } = fake();
        const released = client.release(TOKEN).catch(e => e);
        sent[0].respond(401);
        expect((await released).status).to.equal(401);
    });
});

describe('sseParser', () => {
    const run = (chunks: (string | Buffer)[]): string[] => {
        const out: string[] = [];
        const parse = sseParser(data => out.push(data));
        chunks.forEach(parse);
        return out;
    };

    it('joins several data lines and ignores comments and other fields', () => {
        expect(run([': hello\nevent: message\ndata: a\ndata:b\nid:1\nretry:5\n\n'])).to.deep.equal(['a\nb']);
    });

    it('needs the empty line to complete an event', () => {
        expect(run(['data: a\n'])).to.deep.equal([]);
    });

    it('does not take a CRLF that is cut by the chunks for the end of the event', () => {
        expect(run(['data: a\r', '\ndata: b\r', '\n\r', '\n', 'data: c\r\n\r\n'])).to.deep.equal(['a\nb', 'c']);
    });

    it('reads lines that end with a single CR', () => {
        expect(run(['data: a\r\rdata: b\r\r', 'x'])).to.deep.equal(['a', 'b']);
    });
});

describe('Fp2Client.listen', () => {
    interface Heard {
        events: { values: Record<string, string>; time: number }[];
        closed: (Error | undefined)[];
    }

    const open = (): Heard & { req: FakeRequest; stream: { close(): void } } => {
        const { client, sent } = fake();
        const events: Heard['events'] = [];
        const closed: Heard['closed'] = [];
        const stream = client.listen(
            TOKEN,
            (values, time) => events.push({ values, time }),
            error => closed.push(error),
        );
        return { events, closed, stream, req: sent[0] };
    };

    const event = (data: string, id: number, eol = '\n'): string =>
        ['event: message', `data: ${data}`, `id:${id}`, 'retry:5', '', ''].join(eol);

    it('asks for the event stream with the token and switches the timeout off once the headers are there', () => {
        const { req } = open();
        expect(req.options.path).to.equal('/status');
        expect(req.options.headers).to.deep.equal({
            Accept: 'text/event-stream',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${TOKEN}`,
            // the sensor ends the stream at once if it reads "Connection: close", the default without an agent
            Connection: 'keep-alive',
        });
        expect(req.options.timeout).to.equal(1234);
        expect(req.ended).to.equal(true);
        expect(req.timeouts).to.deep.equal([]);
        req.respond(200);
        expect(req.timeouts).to.deep.equal([0]);
    });

    it('switches keep-alive on at the socket', () => {
        const { req } = open();
        const calls: unknown[][] = [];
        req.emit('socket', { setKeepAlive: (...args: unknown[]) => calls.push(args) });
        expect(calls).to.deep.equal([[true, 30000]]);
    });

    it('reports an event with its values and time', () => {
        const { req, events, closed } = open();
        const res = req.respond(200);
        res.emit('data', Buffer.from(event('{"3.1.85":"0","time":1798584166436}', 2)));
        expect(events).to.deep.equal([{ values: { '3.1.85': '0' }, time: 1798584166436 }]);
        expect(closed).to.deep.equal([]);
    });

    it('reads events that are cut anywhere, byte by byte, with CRLF', () => {
        const { req, events } = open();
        const res = req.respond(200);
        const text = event('{"3.1.85":"1","time":5}', 1, '\r\n') + event('{"name":"Büro","0.4.85":7}', 2, '\r\n');
        for (const byte of Buffer.from(text)) {
            res.emit('data', Buffer.from([byte]));
        }
        expect(events).to.deep.equal([
            { values: { '3.1.85': '1' }, time: 5 },
            { values: { name: 'Büro', '0.4.85': '7' }, time: 0 },
        ]);
    });

    it('reads several events from one chunk, also as text', () => {
        const { req, events } = open();
        const res = req.respond(200);
        res.emit('data', event('{"a":"1","time":1}', 1) + event('{"b":"2","time":2}', 2) + event('{"c":"3"', 3));
        expect(events.map(e => e.values)).to.deep.equal([{ a: '1' }, { b: '2' }]);
    });

    it('skips broken JSON and data that is no object, and goes on', () => {
        const { req, events, closed } = open();
        const res = req.respond(200);
        res.emit('data', event('{"a":', 1) + event('[1,2]', 2) + event('null', 3) + event('{"b":"2","time":"9"}', 4));
        expect(events).to.deep.equal([{ values: { b: '2' }, time: 9 }]);
        expect(closed).to.deep.equal([]);
    });

    it('calls onClose without an error when the sensor closes the stream', () => {
        const { req, closed } = open();
        const res = req.respond(200);
        res.emit('end');
        req.emit('close');
        expect(closed).to.deep.equal([undefined]);
        expect(req.destroyed).to.be.greaterThan(0);
    });

    it('calls onClose once with an error when the connection breaks', () => {
        const { req, closed } = open();
        const res = req.respond(200);
        res.emit('error', new Error(`ECONNRESET ${TOKEN}`));
        req.emit('error', new Error('ECONNRESET'));
        req.emit('close');
        expect(closed).to.have.length(1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
        expect((closed[0] as Fp2Error).status).to.equal(-1);
        expect(closed[0]?.message).to.not.include(TOKEN);
    });

    it('calls onClose with an error when the connection ends without an end of the stream', () => {
        const { req, closed } = open();
        req.respond(200);
        req.emit('close');
        expect(closed).to.have.length(1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
    });

    it('calls onClose with an error when the sensor is not reachable or does not answer', () => {
        const first = open();
        first.req.emit('error', new Error('EHOSTUNREACH'));
        expect((first.closed[0] as Fp2Error).status).to.equal(-1);
        const second = open();
        second.req.emit('timeout');
        expect(second.closed).to.have.length(1);
        expect(second.closed[0]?.message).to.include('timeout');
        expect(second.req.destroyed).to.be.greaterThan(0);
    });

    it('does not call onClose after close() and destroys the request', () => {
        const { req, stream, events, closed } = open();
        const res = req.respond(200);
        stream.close();
        expect(req.destroyed).to.be.greaterThan(0);
        res.emit('data', event('{"a":"1"}', 1));
        res.emit('error', new Error('aborted'));
        res.emit('end');
        req.emit('error', new Error('socket hang up'));
        req.emit('close');
        expect(closed).to.deep.equal([]);
        expect(events).to.deep.equal([]);
    });

    it('can be closed before the headers are there', () => {
        const { req, stream, closed } = open();
        stream.close();
        expect(req.destroyed).to.be.greaterThan(0);
        req.respond(200);
        req.emit('close');
        expect(closed).to.deep.equal([]);
    });

    it('calls onClose with the status when the sensor refuses the token, although the connection stays open', () => {
        const { req, events, closed } = open();
        req.respond(401);
        expect(closed).to.have.length(1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
        expect((closed[0] as Fp2Error).status).to.equal(FP2_STATUS_BAD_TOKEN);
        expect(req.destroyed).to.be.greaterThan(0);
        expect(events).to.deep.equal([]);
    });

    it('reports a request function that throws by onClose, after listen has returned', async () => {
        const client = new Fp2Client('192.0.2.10', {
            request: () => {
                throw new Error('bad address');
            },
        });
        const closed: (Error | undefined)[] = [];
        client.listen(
            TOKEN,
            () => undefined,
            error => closed.push(error),
        );
        expect(closed).to.deep.equal([]);
        await Promise.resolve();
        expect(closed).to.have.length(1);
        expect(closed[0]).to.be.instanceOf(Fp2Error);
    });
});

/** Builds DNS packets by hand; names are compressed with pointers to their earlier use. */
class Packet {
    private readonly bytes: number[] = [];
    private readonly seen = new Map<string, number>();
    private count = 0;

    public constructor(private readonly flags = 0x8400) {
        this.bytes.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }

    private name(name: string): number[] {
        const out: number[] = [];
        const labels = name.split('.');
        for (let i = 0; i < labels.length; i++) {
            const tail = labels.slice(i).join('.');
            const at = this.seen.get(tail);
            if (at !== undefined) {
                out.push(0xc0 | (at >> 8), at & 0xff);
                return out;
            }
            this.seen.set(tail, this.bytes.length + out.length);
            out.push(labels[i].length, ...Buffer.from(labels[i]));
        }
        out.push(0);
        return out;
    }

    private record(name: string, type: number, data: (at: number) => number[], ttl = 120): this {
        this.bytes.push(...this.name(name));
        this.bytes.push(0, type, 0x80, 1, 0, 0, ttl >> 8, ttl & 0xff);
        const rdata = data(this.bytes.length + 2);
        this.bytes.push(rdata.length >> 8, rdata.length & 0xff, ...rdata);
        this.count++;
        return this;
    }

    // rdata is written after the two bytes of its length, names in it must know where they start
    private nameAt(name: string, at: number, before: number[] = []): number[] {
        const filler = at + before.length - this.bytes.length;
        this.bytes.push(...Array.from({ length: filler }, () => 0));
        const out = this.name(name);
        this.bytes.length -= filler;
        return [...before, ...out];
    }

    public ptr(name: string, target: string, ttl?: number): this {
        return this.record(name, 12, at => this.nameAt(target, at), ttl);
    }

    public srv(name: string, host: string, port: number, ttl?: number): this {
        return this.record(name, 33, at => this.nameAt(host, at, [0, 0, 0, 0, port >> 8, port & 0xff]), ttl);
    }

    public txt(name: string, entries: string[], ttl?: number): this {
        return this.record(name, 16, () => entries.flatMap(e => [Buffer.byteLength(e), ...Buffer.from(e)]), ttl);
    }

    public a(name: string, ip: string, ttl?: number): this {
        return this.record(name, 1, () => ip.split('.').map(Number), ttl);
    }

    public other(name: string, type: number, data: number[]): this {
        return this.record(name, type, () => data);
    }

    public build(): Buffer {
        const packet = Buffer.from(this.bytes);
        packet.writeUInt16BE(this.flags, 2);
        // the first record is an answer, the others are additional records, as the sensor sends them
        packet.writeUInt16BE(Math.min(this.count, 1), 6);
        packet.writeUInt16BE(Math.max(this.count - 1, 0), 10);
        return packet;
    }
}

const SERVICE = '_Aqara-FP2._tcp.local';

/**
 * The answer of one sensor: PTR, SRV, TXT and A in one packet.
 *
 * @param serial serial number
 * @param ip address in the A record
 * @param withSerial false leaves serialNumber out of the TXT record
 */
function sensor(serial: string, ip: string, withSerial = true): Buffer {
    const instance = `Presence-Sensor-FP2-${serial.slice(-4)}.${SERVICE}`;
    const host = `Aqara-FP2-${serial.slice(-4)}.local`;
    const mac = serial.match(/../g)?.join(':') ?? '';
    const txt = [`mac=${mac}`, 'mnid=Id3A', 'setupid=008', 'empty', ...(withSerial ? [`serialNumber=${serial}`] : [])];
    return new Packet().ptr(SERVICE, instance).srv(instance, host, 443).txt(instance, txt).a(host, ip).build();
}

class FakeSocket extends EventEmitter implements DgramLike {
    public sent: { message: Buffer; port: number; address: string }[] = [];
    public groups: string[] = [];
    public bound: number[] = [];
    public closed = 0;
    // fail: ports that cannot be bound; 'event' emits an error, 'throw' throws
    public constructor(
        private readonly fail: Record<number, 'event' | 'throw'> = {},
        private readonly failMembership = false,
        private readonly failSend = false,
    ) {
        super();
    }
    public bind(port: number): void {
        this.bound.push(port);
        if (this.fail[port] === 'throw') {
            throw new Error('EINVAL');
        }
        queueMicrotask(() => this.emit(this.fail[port] ? 'error' : 'listening', new Error('EADDRINUSE')));
    }
    public addMembership(group: string): void {
        if (this.failMembership) {
            throw new Error('ENODEV');
        }
        this.groups.push(group);
    }
    public send(message: Buffer, port: number, address: string): void {
        if (this.failSend) {
            throw new Error('ENETUNREACH');
        }
        this.sent.push({ message, port, address });
    }
    public close(): void {
        this.closed++;
    }
}

/**
 * Runs the search with fake sockets. The packets arrive while the search waits for the first time.
 *
 * @param packets what arrives: payload and address of the sender
 * @param sockets the sockets that are handed out, in this order
 */
async function search(
    packets: [Buffer, string][],
    sockets: FakeSocket[] = [new FakeSocket()],
): Promise<{ found: Awaited<ReturnType<typeof discoverFp2>>; waits: number[]; used: FakeSocket[] }> {
    const used: FakeSocket[] = [];
    const waits: number[] = [];
    const found = await discoverFp2(3000, {
        socket: () => {
            const socket = sockets.shift();
            if (!socket) {
                throw new Error('no more sockets');
            }
            used.push(socket);
            return socket;
        },
        delay: ms => {
            if (waits.push(ms) === 1) {
                for (const [packet, address] of packets) {
                    used[used.length - 1].emit('message', packet, { address, port: 5353 });
                }
            }
            return Promise.resolve();
        },
    });
    return { found, waits, used };
}

describe('mDNS packets', () => {
    it('builds a query with one PTR question for the service', () => {
        const query = buildQuery();
        expect(query.subarray(0, 12)).to.deep.equal(Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        const name = '\x0a_Aqara-FP2\x04_tcp\x05local\x00';
        expect(query.subarray(12).toString('latin1')).to.equal(`${name}\x00\x0c\x00\x01`);
    });

    it('reads PTR, SRV, TXT and A with compressed names', () => {
        const packet = sensor('54EF44AABBCC', '192.0.2.21');
        // the test is only worth something if the packet really is compressed
        expect(packet.filter(byte => byte === 0xc0).length).to.be.greaterThan(3);
        expect(packet.indexOf('_tcp')).to.equal(packet.lastIndexOf('_tcp'));
        const instance = 'presence-sensor-fp2-bbcc._aqara-fp2._tcp.local';
        expect(parseAnswer(packet)).to.deep.equal([
            { name: '_aqara-fp2._tcp.local', type: 12, ttl: 120, target: instance },
            { name: instance, type: 33, ttl: 120, port: 443, target: 'aqara-fp2-bbcc.local' },
            {
                name: instance,
                type: 16,
                ttl: 120,
                txt: { mac: '54:EF:44:AA:BB:CC', mnid: 'Id3A', setupid: '008', serialnumber: '54EF44AABBCC' },
            },
            { name: 'aqara-fp2-bbcc.local', type: 1, ttl: 120, ip: '192.0.2.21' },
        ]);
    });

    it('skips the question of an answer and records of other types', () => {
        const head = Buffer.from([0, 0, 0x84, 0, 0, 1, 0, 2, 0, 0, 0, 0]);
        const question = Buffer.from('\x04host\x05local\x00\x00\x01\x00\x01', 'latin1');
        const aaaa = Buffer.from([0xc0, 12, 0, 28, 0, 1, 0, 0, 0, 120, 0, 16, ...Array.from({ length: 16 }, () => 1)]);
        const a = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 192, 0, 2, 7]);
        expect(parseAnswer(Buffer.concat([head, question, aaaa, a]))).to.deep.equal([
            { name: 'host.local', type: 1, ttl: 120, ip: '192.0.2.7' },
        ]);
    });

    it('ignores queries and broken packets', () => {
        const good = sensor('54EF44AABBCC', '192.0.2.21');
        expect(parseAnswer(buildQuery())).to.deep.equal([]);
        expect(parseAnswer(Buffer.alloc(0))).to.deep.equal([]);
        expect(parseAnswer(Buffer.from([1, 2, 3]))).to.deep.equal([]);
        // cut anywhere: never a throw, never half a packet
        for (let length = 0; length < good.length; length++) {
            expect(parseAnswer(good.subarray(0, length))).to.deep.equal([]);
        }
        const tooMany = Buffer.from(good);
        tooMany.writeUInt16BE(9, 6);
        expect(parseAnswer(tooMany)).to.deep.equal([]);
    });

    it('ends on a name whose pointers form a loop', () => {
        const head = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
        const self = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 192, 0, 2, 7]);
        expect(parseAnswer(Buffer.concat([head, self]))).to.deep.equal([]);
        const pair = Buffer.from([0xc0, 14, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 192, 0, 2, 7]);
        expect(parseAnswer(Buffer.concat([head, pair]))).to.deep.equal([]);
    });
});

describe('discoverFp2', () => {
    it('joins the group on the port of mDNS, asks twice and closes the socket', async () => {
        const { found, waits, used } = await search([]);
        expect(found).to.deep.equal([]);
        expect(used).to.have.length(1);
        expect(used[0].bound).to.deep.equal([5353]);
        expect(used[0].groups).to.deep.equal(['224.0.0.251']);
        expect(used[0].sent).to.have.length(2);
        expect(used[0].sent[0]).to.deep.include({ port: 5353, address: '224.0.0.251' });
        expect(used[0].sent[0].message).to.deep.equal(buildQuery());
        expect(waits).to.deep.equal([1000, 2000]);
        expect(used[0].closed).to.equal(1);
    });

    it('finds two sensors and reports each once', async () => {
        const first = sensor('54EF44AABBCC', '192.0.2.21');
        const second = sensor('54EF44AABBDD', '192.0.2.22');
        const { found } = await search([
            [first, '192.0.2.21'],
            [second, '192.0.2.22'],
            [first, '192.0.2.21'],
            [second, '192.0.2.22'],
        ]);
        expect(found).to.deep.equal([
            { serialNumber: '54EF44AABBCC', ip: '192.0.2.21', port: 443 },
            { serialNumber: '54EF44AABBDD', ip: '192.0.2.22', port: 443 },
        ]);
    });

    it('takes the address from the A record, not from the sender', async () => {
        const { found } = await search([[sensor('54EF44AABBCC', '192.0.2.21'), '192.0.2.99']]);
        expect(found).to.deep.equal([{ serialNumber: '54EF44AABBCC', ip: '192.0.2.21', port: 443 }]);
    });

    it('prefers what the sensor says itself over the cache of another host', async () => {
        const own = sensor('54EF44AABBCC', '192.0.2.21');
        const stale = sensor('54EF44AABBCC', '192.0.2.50');
        for (const order of [
            [own, stale],
            [stale, own],
        ]) {
            const { found } = await search([
                [order[0], order[0] === own ? '192.0.2.21' : '192.0.2.99'],
                [order[1], order[1] === own ? '192.0.2.21' : '192.0.2.99'],
            ]);
            expect(found).to.deep.equal([{ serialNumber: '54EF44AABBCC', ip: '192.0.2.21', port: 443 }]);
        }
    });

    it('puts a sensor together from records that arrive in separate packets', async () => {
        const instance = `Presence-Sensor-FP2-BBCC.${SERVICE}`;
        const { found } = await search([
            [new Packet().a('Aqara-FP2-BBCC.local', '192.0.2.21').build(), '192.0.2.21'],
            [new Packet().txt(instance, ['serialNumber=54EF44AABBCC']).build(), '192.0.2.21'],
            [new Packet().srv(instance, 'Aqara-FP2-BBCC.local', 8443).build(), '192.0.2.21'],
        ]);
        expect(found).to.deep.equal([{ serialNumber: '54EF44AABBCC', ip: '192.0.2.21', port: 8443 }]);
    });

    it('takes the serial number from the MAC address if the TXT record has none', async () => {
        const { found } = await search([[sensor('54EF44AABBCC', '192.0.2.21', false), '192.0.2.21']]);
        expect(found.map(f => f.serialNumber)).to.deep.equal(['54EF44AABBCC']);
    });

    it('leaves out a sensor without address, without SRV or without serial number', async () => {
        const instance = `X.${SERVICE}`;
        const { found } = await search([
            [new Packet().ptr(SERVICE, instance).txt(instance, ['serialNumber=54EF44AABBCC']).build(), '192.0.2.21'],
            [new Packet().srv(`Y.${SERVICE}`, 'y.local', 443).a('y.local', '192.0.2.22').build(), '192.0.2.22'],
            [new Packet().srv(`Z.${SERVICE}`, 'z.local', 443).txt(`Z.${SERVICE}`, ['mac=54:EF']).build(), '192.0.2.23'],
        ]);
        expect(found).to.deep.equal([]);
    });

    it('ignores other services, goodbyes, queries and broken packets', async () => {
        const hap = '_hap._tcp.local';
        const other = new Packet()
            .ptr(hap, `Hub.${hap}`)
            .srv(`Hub.${hap}`, 'hub.local', 443)
            .txt(`Hub.${hap}`, ['serialNumber=54EF44AABBEE'])
            .a('hub.local', '192.0.2.30')
            .other('hub.local', 47, [1, 2, 3])
            .build();
        const instance = `Gone.${SERVICE}`;
        const goodbye = new Packet()
            .ptr(SERVICE, instance, 0)
            .srv(instance, 'gone.local', 443, 0)
            .txt(instance, ['serialNumber=54EF44AABBFF'], 0)
            .a('gone.local', '192.0.2.31', 0)
            .build();
        const good = sensor('54EF44AABBCC', '192.0.2.21');
        const { found } = await search([
            [other, '192.0.2.30'],
            [goodbye, '192.0.2.31'],
            [buildQuery(), '192.0.2.40'],
            [good.subarray(0, good.length - 3), '192.0.2.21'],
            [Buffer.from('not dns at all'), '192.0.2.41'],
            [good, '192.0.2.21'],
        ]);
        expect(found).to.deep.equal([{ serialNumber: '54EF44AABBCC', ip: '192.0.2.21', port: 443 }]);
    });

    it('switches to a random port without the group if the port of mDNS is taken', async () => {
        for (const how of ['event', 'throw'] as const) {
            const sockets = [new FakeSocket({ 5353: how }), new FakeSocket()];
            const { found, used } = await search([[sensor('54EF44AABBCC', '192.0.2.21'), '192.0.2.21']], sockets);
            expect(used).to.have.length(2);
            expect(used[0].closed).to.equal(1);
            expect(used[1].bound).to.deep.equal([0]);
            expect(used[1].groups).to.deep.equal([]);
            expect(used[1].sent).to.have.length(2);
            expect(used[1].closed).to.equal(1);
            expect(found).to.have.length(1);
        }
    });

    it('switches to a random port if the group cannot be joined', async () => {
        const { used } = await search([], [new FakeSocket({}, true), new FakeSocket()]);
        expect(used).to.have.length(2);
        expect(used[0].closed).to.equal(1);
        expect(used[1].bound).to.deep.equal([0]);
    });

    it('resolves with nothing if no socket can be bound or created', async () => {
        const sockets = [new FakeSocket({ 5353: 'event' }), new FakeSocket({ 0: 'event' })];
        const failed = await search([], sockets);
        expect(failed.found).to.deep.equal([]);
        expect(failed.waits).to.deep.equal([]);
        expect(failed.used.map(s => s.closed)).to.deep.equal([1, 1]);
        expect((await search([], [])).found).to.deep.equal([]);
        const second = await search([], [new FakeSocket({ 5353: 'event' })]);
        expect(second.found).to.deep.equal([]);
        expect(second.used[0].closed).to.equal(1);
    });

    it('survives a send that fails and a later error of the socket', async () => {
        const socket = new FakeSocket({}, false, true);
        const { found, used } = await search([[sensor('54EF44AABBCC', '192.0.2.21'), '192.0.2.21']], [socket]);
        expect(found).to.have.length(1);
        expect(used[0].closed).to.equal(1);
        expect(() => socket.emit('error', new Error('late'))).to.not.throw();
    });

    it('closes the socket and keeps what it has when the delay is cancelled', async () => {
        const socket = new FakeSocket();
        const found = await discoverFp2(3000, {
            socket: () => socket,
            delay: () => {
                socket.emit('message', sensor('54EF44AABBCC', '192.0.2.21'), { address: '192.0.2.21' });
                return Promise.reject(new Error('adapter is stopping'));
            },
        });
        expect(found).to.have.length(1);
        expect(socket.closed).to.equal(1);
    });
});
