"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var aqara_api_exports = {};
__export(aqara_api_exports, {
  AqaraApi: () => AqaraApi,
  AqaraError: () => AqaraError,
  CODES_ACCESS_TOKEN: () => CODES_ACCESS_TOKEN,
  CODES_REFRESH_TOKEN: () => CODES_REFRESH_TOKEN,
  CODE_BAD_SIGN: () => CODE_BAD_SIGN,
  CODE_BAD_TOKEN: () => CODE_BAD_TOKEN,
  CODE_TOO_MANY: () => CODE_TOO_MANY,
  REGIONS: () => REGIONS,
  sign: () => sign
});
module.exports = __toCommonJS(aqara_api_exports);
var import_node_crypto = require("node:crypto");
const REGIONS = {
  eu: "open-ger.aqara.com",
  us: "open-usa.aqara.com",
  cn: "open-cn.aqara.com",
  kr: "open-kr.aqara.com",
  ru: "open-ru.aqara.com",
  sg: "open-sg.aqara.com"
};
const CODE_BAD_SIGN = 106;
const CODE_BAD_TOKEN = 108;
const CODE_TOO_MANY = 429;
const CODES_ACCESS_TOKEN = [CODE_BAD_TOKEN, 109, 2004, 2005];
const CODES_REFRESH_TOKEN = [2006, 2007];
class AqaraError extends Error {
  constructor(code, intent, detail) {
    super(`Aqara error ${code} at ${intent}${detail ? `: ${detail}` : ""}`);
    this.code = code;
    this.intent = intent;
    this.name = "AqaraError";
  }
  code;
  intent;
}
function sign(keys, nonce, time, accessToken) {
  const token = accessToken ? `Accesstoken=${accessToken}&` : "";
  const base = `${token}Appid=${keys.appId}&Keyid=${keys.keyId}&Nonce=${nonce}&Time=${time}${keys.appKey}`;
  return (0, import_node_crypto.createHash)("md5").update(base.toLowerCase()).digest("hex");
}
const PAGE_SIZE = 50;
const VALUE_BATCH = 20;
const MAX_PAGES = 40;
class AqaraApi {
  constructor(keys, options = {}) {
    this.keys = keys;
    const host = REGIONS[keys.region];
    if (!host) {
      throw new Error(`Unknown region "${keys.region}"`);
    }
    this.host = host;
    this.fetch = options.fetch ?? fetch;
    this.timeout = options.timeout ?? 15e3;
    this.gap = options.gap ?? 250;
    this.delay = options.delay;
    this.onTokens = options.onTokens;
  }
  keys;
  accessToken = "";
  host;
  fetch;
  timeout;
  gap;
  delay;
  onTokens;
  queue = Promise.resolve();
  stopped = false;
  abort = new AbortController();
  /** Lets the running, every waiting and every later request fail; used on unload. */
  stop() {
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
  call(intent, data, withToken = true) {
    return this.enqueue(() => this.send(intent, data, withToken));
  }
  enqueue(action) {
    const run = this.queue.then(action);
    this.queue = run.then(
      () => this.pause(),
      () => this.pause()
    );
    return run;
  }
  pause() {
    if (this.stopped || this.gap <= 0 || !this.delay) {
      return Promise.resolve();
    }
    return this.delay(this.gap);
  }
  async send(intent, data, withToken) {
    if (this.stopped) {
      throw new AqaraError(-1, intent, "adapter is stopping");
    }
    const token = withToken ? this.accessToken : "";
    if (withToken && !token) {
      throw new AqaraError(CODE_BAD_TOKEN, intent, "not logged in");
    }
    const nonce = (0, import_node_crypto.randomBytes)(8).toString("hex");
    const time = String(Date.now());
    const headers = {
      "Content-Type": "application/json",
      Appid: this.keys.appId,
      Keyid: this.keys.keyId,
      Nonce: nonce,
      Time: time,
      Sign: sign(this.keys, nonce, time, token),
      Lang: "en"
    };
    if (token) {
      headers.Accesstoken = token;
    }
    let status;
    let text;
    try {
      const response = await this.fetch(`https://${this.host}/v3.0/open/api`, {
        method: "POST",
        headers,
        body: JSON.stringify({ intent, data }),
        signal: AbortSignal.any([AbortSignal.timeout(this.timeout), this.abort.signal])
      });
      status = response.status;
      text = await response.text();
    } catch (e) {
      const name = e instanceof Error ? e.name : "Error";
      throw new AqaraError(-1, intent, name === "TimeoutError" ? "timeout" : "server not reachable");
    }
    let reply;
    try {
      reply = JSON.parse(text);
    } catch {
      throw new AqaraError(-1, intent, `HTTP ${status}, answer is not JSON`);
    }
    if (typeof reply?.code !== "number") {
      throw new AqaraError(-1, intent, `HTTP ${status}, answer has no code`);
    }
    if (reply.code !== 0) {
      const details = intent.startsWith("config.auth.") ? null : reply.msgDetails;
      throw new AqaraError(reply.code, intent, [reply.message, details].filter(Boolean).join(" "));
    }
    return reply.result;
  }
  async pages(intent, data) {
    const all = [];
    for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
      const page = await this.call(intent, { ...data, pageNum, pageSize: PAGE_SIZE });
      if (!Array.isArray(page?.data)) {
        throw new AqaraError(-1, intent, "answer has no list");
      }
      const rows = page.data;
      all.push(...rows);
      const total = page.totalCount;
      if (rows.length === 0 || (typeof total === "number" ? all.length >= total : rows.length < PAGE_SIZE)) {
        break;
      }
    }
    return all;
  }
  /**
   * Tells whether the keys are valid at this server, without a login: the cloud answers 108 then, 106 otherwise.
   */
  async keysAreValid() {
    try {
      await this.call("query.position.info", { pageNum: 1, pageSize: 1 }, false);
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
  async requestAuthCode(account) {
    await this.call("config.auth.getAuthCode", { account, accountType: 0, accessTokenValidity: "7d" }, false);
  }
  /**
   * Exchanges the authorization code for tokens.
   *
   * @param account the account the code was sent to
   * @param authCode the code from the mail
   */
  login(account, authCode) {
    const intent = "config.auth.getToken";
    return this.enqueue(
      async () => this.take(await this.send(intent, { authCode, account, accountType: 0 }, false), intent)
    );
  }
  /**
   * Gets new tokens. The old access token and the old refresh token are invalid afterwards.
   *
   * @param refreshToken the current refresh token
   */
  refresh(refreshToken) {
    const intent = "config.auth.refreshToken";
    return this.enqueue(
      async () => this.take(await this.send(intent, { refreshToken }, false), intent)
    );
  }
  async take(tokens, intent) {
    if (!tokens?.accessToken || !tokens.refreshToken) {
      throw new AqaraError(-1, intent, "answer has no tokens");
    }
    await this.onTokens?.(tokens);
    this.accessToken = tokens.accessToken;
    return tokens;
  }
  /** All devices of the account. */
  devices() {
    return this.pages("query.device.info", {});
  }
  /**
   * The description of all resources of a model.
   *
   * @param model model of a device, for example lumi.motion.agl001
   */
  async resourceInfo(model) {
    return await this.call("query.resource.info", { model }) ?? [];
  }
  /**
   * The current values of all resources of the given devices.
   *
   * @param dids ids of the devices
   */
  async resourceValues(dids) {
    const all = [];
    for (let i = 0; i < dids.length; i += VALUE_BATCH) {
      const resources = dids.slice(i, i + VALUE_BATCH).map((subjectId) => ({ subjectId }));
      all.push(...await this.call("query.resource.value", { resources }) ?? []);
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
  async writeResource(did, resourceId, value) {
    await this.call("write.resource.device", [{ subjectId: did, resources: [{ resourceId, value }] }]);
  }
  /** All scenes of the account. */
  scenes() {
    return this.pages("query.scene.listByPositionId", {});
  }
  /**
   * Starts a scene.
   *
   * @param sceneId id of the scene
   */
  async runScene(sceneId) {
    await this.call("config.scene.run", { sceneId });
  }
  /** All automations of the account. */
  linkages() {
    return this.pages("query.linkage.listByPositionId", {});
  }
  /**
   * Switches an automation on or off.
   *
   * @param linkageId id of the automation
   * @param enable true to switch it on
   */
  async enableLinkage(linkageId, enable) {
    await this.call("config.linkage.enable", { linkageId, enable: enable ? 1 : 0 });
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AqaraApi,
  AqaraError,
  CODES_ACCESS_TOKEN,
  CODES_REFRESH_TOKEN,
  CODE_BAD_SIGN,
  CODE_BAD_TOKEN,
  CODE_TOO_MANY,
  REGIONS,
  sign
});
//# sourceMappingURL=aqara-api.js.map
