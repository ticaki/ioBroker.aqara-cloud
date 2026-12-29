// Aqara Open API v3: Test der Zugangsdaten und der FP2-Reset-Szene
//   node aqara-test.ts keys            Keys an allen Regionen prüfen (ändert nichts, verschickt nichts)
//   node aqara-test.ts code            Autorisierungscode an das Aqara-Konto schicken
//   node aqara-test.ts token <code>    Code gegen Token tauschen (landet in token.json)
//   node aqara-test.ts scenes          Szenen auflisten
//   node aqara-test.ts run <sceneId>   Szene starten
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const REGIONS: Record<string, string> = {
  eu: 'open-ger.aqara.com',
  cn: 'open-cn.aqara.com',
  us: 'open-usa.aqara.com',
  kr: 'open-kr.aqara.com',
  ru: 'open-ru.aqara.com',
  sg: 'open-sg.aqara.com',
};
type Config = { appId: string; keyId: string; appKey: string; account: string; region: string };
type Reply = { code: number; message?: string; msgDetails?: string; result?: any };

const cfg: Config = JSON.parse(readFileSync(new URL('config.json', import.meta.url), 'utf8'));
const tokenFile = new URL('token.json', import.meta.url);

async function call(region: string, intent: string, data: object, token?: string): Promise<Reply> {
  const nonce = randomBytes(8).toString('hex');
  const time = String(Date.now());
  const base = (token ? `Accesstoken=${token}&` : '') +
    `Appid=${cfg.appId}&Keyid=${cfg.keyId}&Nonce=${nonce}&Time=${time}${cfg.appKey}`;
  const sign = createHash('md5').update(base.toLowerCase()).digest('hex');
  const res = await fetch(`https://${REGIONS[region]}/v3.0/open/api`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Appid: cfg.appId, Keyid: cfg.keyId,
      Nonce: nonce, Time: time, Sign: sign, Lang: 'en', ...(token ? { Accesstoken: token } : {}),
    },
    body: JSON.stringify({ intent, data }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`); }
}
function ok(r: Reply): any {
  if (r.code !== 0) throw new Error(`Aqara-Fehler ${r.code}: ${r.message ?? ''} ${r.msgDetails ?? ''}`);
  return r.result;
}

const [cmd, arg] = process.argv.slice(2);
if (!cfg.appId || !cfg.keyId || !cfg.appKey) throw new Error('config.json ist noch nicht ausgefüllt');
const region = cfg.region;
const token = (): string => JSON.parse(readFileSync(tokenFile, 'utf8')).accessToken;

switch (cmd) {
  case 'keys':
    for (const r of Object.keys(REGIONS)) {
      try {
        const a = await call(r, 'query.position.info', { pageNum: 1, pageSize: 1 });
        console.log(r, a.code, a.message ?? '', a.msgDetails ?? '');
      } catch (e) { console.log(r, 'nicht erreichbar:', (e as Error).message); }
    }
    break;
  case 'code':
    if (!cfg.account) throw new Error('account fehlt in config.json');
    ok(await call(region, 'config.auth.getAuthCode', { account: cfg.account, accountType: 0, accessTokenValidity: '7d' }));
    console.log('Code angefordert');
    break;
  case 'token': {
    if (!arg) throw new Error('Code fehlt');
    const t = ok(await call(region, 'config.auth.getToken', { authCode: arg, account: cfg.account, accountType: 0 }));
    writeFileSync(tokenFile, JSON.stringify(t, null, 2), { mode: 0o600 });
    console.log('Token gespeichert, gültig (s):', t.expiresIn);
    break;
  }
  case 'scenes': {
    const pos = ok(await call(region, 'query.position.info', { pageNum: 1, pageSize: 50 }, token()));
    for (const p of pos.data ?? []) {
      const s = ok(await call(region, 'query.scene.listByPositionId', { positionId: p.positionId, pageNum: 1, pageSize: 100 }, token()));
      console.log(p.positionName, p.positionId);
      for (const x of s.data ?? []) console.log('   ', x.sceneId, x.name);
    }
    break;
  }
  case 'run':
    if (!arg) throw new Error('sceneId fehlt');
    ok(await call(region, 'config.scene.run', { sceneId: arg }, token()));
    console.log('Szene gestartet');
    break;
  default: console.log('Befehle: keys | code | token <code> | scenes | run <sceneId>');
}
