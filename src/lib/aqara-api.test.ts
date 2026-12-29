import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { AqaraApi, AqaraError, sign, type AqaraKeys, type AqaraTokens } from './aqara-api';

const keys: AqaraKeys = { region: 'eu', appId: 'AppA', keyId: 'K.Key', appKey: 'SecretB' };

interface Sent {
    url: string;
    headers: Record<string, string>;
    body: { intent: string; data: any };
}

/**
 * Builds a client whose requests are answered from a list.
 *
 * @param answers one answer per request: the body as an object, as text, or an error to throw
 * @param onTokens passed on to the client
 */
function fake(answers: unknown[], onTokens?: (tokens: AqaraTokens) => Promise<void>): { api: AqaraApi; sent: Sent[] } {
    const sent: Sent[] = [];
    const api = new AqaraApi(keys, {
        gap: 0,
        onTokens,
        fetch: (url, init) => {
            sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
            const answer = answers.shift();
            if (answer instanceof Error) {
                return Promise.reject(answer);
            }
            const body = typeof answer === 'string' ? answer : JSON.stringify(answer);
            return Promise.resolve({ status: 200, text: () => Promise.resolve(body) });
        },
    });
    return { api, sent };
}

const ok = (result: unknown): unknown => ({ code: 0, message: 'Success', result });

describe('signature', () => {
    it('is the md5 of the lower-cased header values and the app key', () => {
        const expected = createHash('md5').update('appid=appa&keyid=k.key&nonce=n1&time=42secretb').digest('hex');
        expect(sign(keys, 'N1', '42')).to.equal(expected);
    });

    it('starts with the access token after the login', () => {
        const expected = createHash('md5')
            .update('accesstoken=tok&appid=appa&keyid=k.key&nonce=n1&time=42secretb')
            .digest('hex');
        expect(sign(keys, 'N1', '42', 'Tok')).to.equal(expected);
    });
});

describe('client', () => {
    it('rejects an unknown region', () => {
        expect(() => new AqaraApi({ ...keys, region: 'xx' })).to.throw('Unknown region');
    });

    it('sends intent, data and a valid signature to the server of the region', async () => {
        const { api, sent } = fake([ok({ data: [], totalCount: 0 })]);
        api.accessToken = 'Tok';
        await api.devices();
        expect(sent).to.have.length(1);
        expect(sent[0].url).to.equal('https://open-ger.aqara.com/v3.0/open/api');
        expect(sent[0].body.intent).to.equal('query.device.info');
        const h = sent[0].headers;
        expect(h.Accesstoken).to.equal('Tok');
        expect(h.Sign).to.equal(sign(keys, h.Nonce, h.Time, 'Tok'));
    });

    it('does not ask the cloud without a token', async () => {
        const { api, sent } = fake([]);
        expect((await api.devices().catch(e => e)).code).to.equal(108);
        expect(sent).to.have.length(0);
    });

    it('reads all pages', async () => {
        const page = (from: number, count: number): unknown =>
            ok({ data: Array.from({ length: count }, (_, i) => ({ did: `d${from + i}` })), totalCount: 70 });
        const { api, sent } = fake([page(0, 50), page(50, 20)]);
        api.accessToken = 'Tok';
        expect(await api.devices()).to.have.length(70);
        expect(sent.map(s => s.body.data.pageNum)).to.deep.equal([1, 2]);
    });

    it('reads on while the total is not reached, even after a short page', async () => {
        const page = (count: number): unknown =>
            ok({ data: Array.from({ length: count }, () => ({})), totalCount: 45 });
        const { api, sent } = fake([page(30), page(15)]);
        api.accessToken = 'Tok';
        expect(await api.devices()).to.have.length(45);
        expect(sent).to.have.length(2);
    });

    it('takes an answer without a list as an error, not as an empty account', async () => {
        const { api } = fake([ok(null)]);
        api.accessToken = 'Tok';
        expect((await api.devices().catch(e => e)).code).to.equal(-1);
    });

    it('leaves the details of a failed login out of the error', async () => {
        const { api } = fake([{ code: 811, message: 'Wrong code', msgDetails: 'account a@b.c code 123' }]);
        const error = await api.login('a@b.c', '123').catch(e => e);
        expect(error.code).to.equal(811);
        expect(error.message).to.not.include('a@b.c');
    });

    it('turns a code of the cloud into an error without secrets', async () => {
        const { api } = fake([{ code: 106, message: 'Request failed. Please try again.' }]);
        api.accessToken = 'Tok';
        const error = await api.runScene('s1').catch(e => e);
        expect(error).to.be.instanceOf(AqaraError);
        expect(error.code).to.equal(106);
        expect(error.message).to.not.include('SecretB').and.not.include('Tok').and.not.include('K.Key');
    });

    it('reports a failed request and an answer that is not JSON with code -1', async () => {
        const { api } = fake([new Error('getaddrinfo SecretB'), '<html>']);
        api.accessToken = 'Tok';
        const first = await api.runScene('s1').catch(e => e);
        expect(first.code).to.equal(-1);
        expect(first.message).to.not.include('SecretB');
        expect((await api.runScene('s1').catch(e => e)).code).to.equal(-1);
    });

    it('takes 108 without a token as valid keys and 106 as invalid keys', async () => {
        const { api, sent } = fake([{ code: 108 }, { code: 106 }]);
        expect(await api.keysAreValid()).to.equal(true);
        expect(await api.keysAreValid()).to.equal(false);
        expect(sent[0].headers).to.not.have.property('Accesstoken');
    });

    it('stores new tokens before the next request is sent', async () => {
        const order: string[] = [];
        const tokens = { accessToken: 'New', refreshToken: 'R2', expiresIn: '604800', openId: 'o' };
        const { api, sent } = fake([ok(tokens), ok('')], async () => {
            await new Promise(resolve => setTimeout(resolve, 20));
            order.push('stored');
        });
        api.accessToken = 'Old';
        const refreshed = api.refresh('R1');
        const run = api.runScene('s1').then(() => order.push('scene'));
        await Promise.all([refreshed, run]);
        expect(order).to.deep.equal(['stored', 'scene']);
        expect(sent[0].body).to.deep.equal({ intent: 'config.auth.refreshToken', data: { refreshToken: 'R1' } });
        expect(sent[1].headers.Accesstoken).to.equal('New');
    });

    it('rejects an answer without tokens', async () => {
        const { api } = fake([ok({})]);
        expect(await api.login('a@b.c', '123').catch(e => e)).to.be.instanceOf(AqaraError);
        expect(api.accessToken).to.equal('');
    });

    it('writes a resource as an array and switches an automation with 0 and 1', async () => {
        const { api, sent } = fake([ok(''), ok(''), ok('')]);
        api.accessToken = 'Tok';
        await api.writeResource('d1', '4.1.85', '1');
        await api.enableLinkage('l1', true);
        await api.enableLinkage('l1', false);
        expect(sent[0].body.data).to.deep.equal([
            { subjectId: 'd1', resources: [{ resourceId: '4.1.85', value: '1' }] },
        ]);
        expect(sent[1].body.data).to.deep.equal({ linkageId: 'l1', enable: 1 });
        expect(sent[2].body.data).to.deep.equal({ linkageId: 'l1', enable: 0 });
    });

    it('asks for the values of many devices in batches', async () => {
        const { api, sent } = fake([ok([{ resourceId: 'a' }]), ok([{ resourceId: 'b' }]), ok(null)]);
        api.accessToken = 'Tok';
        const values = await api.resourceValues(Array.from({ length: 45 }, (_, i) => `d${i}`));
        expect(values).to.have.length(2);
        expect(sent.map(s => s.body.data.resources.length)).to.deep.equal([20, 20, 5]);
    });

    it('pauses between two requests with the delay it was given', async () => {
        const waited: number[] = [];
        const api = new AqaraApi(keys, {
            gap: 250,
            delay: ms => {
                waited.push(ms);
                return Promise.resolve();
            },
            fetch: () => Promise.resolve({ status: 200, text: () => Promise.resolve(JSON.stringify(ok(''))) }),
        });
        api.accessToken = 'Tok';
        await api.runScene('s1');
        await api.runScene('s2');
        expect(waited[0]).to.equal(250);
    });

    it('fails every request after stop', async () => {
        const { api, sent } = fake([]);
        api.accessToken = 'Tok';
        api.stop();
        expect((await api.runScene('s1').catch(e => e)).code).to.equal(-1);
        expect(sent).to.have.length(0);
    });
});
