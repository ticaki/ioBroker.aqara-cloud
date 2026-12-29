"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var utils = __toESM(require("@iobroker/adapter-core"));
var import_node_crypto = require("node:crypto");
var import_register = require("source-map-support/register");
var import_aqara_api = require("./lib/aqara-api");
var import_resources = require("./lib/resources");
const SESSION_ID = "info.tokenExpires";
const STRUCTURE_MS = 30 * 6e4;
const DEFAULT_POLL_S = 300;
const MIN_POLL_S = 10;
const REFRESH_VALID_MS = 30 * 24 * 36e5;
const IDLE_MARGIN_MS = 8 * 24 * 36e5;
const IDLE_CHECK_MS = 36e5;
const MAX_POLL_S = 86400;
const MAX_WAIT_MS = 36e5;
const MIN_REFRESH_MS = 1e4;
const CLEANUP_AFTER = 3;
const CODES_NO_PERMISSION = [403, 707, 708, 709, 756, 2008, 2013, 2014];
const CODES_KEYS = [import_aqara_api.CODE_BAD_SIGN, 107, 2002];
const CODES_AUTH_CODE = [811, 816, 820, 2003];
const TOKEN_CODES = [...import_aqara_api.CODES_ACCESS_TOKEN, ...import_aqara_api.CODES_REFRESH_TOKEN];
const text = (e) => e instanceof Error ? e.message : String(e);
const clean = (value) => typeof value === "string" ? value.trim() : "";
class AqaraCloud extends utils.Adapter {
  api;
  session;
  timer;
  pollMs = DEFAULT_POLL_S * 1e3;
  backoff = 1;
  busy = false;
  again = false;
  unloaded = false;
  cloudOk = false;
  structureDue = 0;
  cleanupDue = false;
  renewing;
  loginAt = 0;
  structureAt = 0;
  warned = /* @__PURE__ */ new Set();
  /** how often in a row the cloud did not list the thing of an object */
  missing = /* @__PURE__ */ new Map();
  /** the part of the object id for every device, by the id of the cloud */
  deviceIds = /* @__PURE__ */ new Map();
  lastProblem = "";
  devices = [];
  /** descriptions of the resources by model and resource id */
  models = /* @__PURE__ */ new Map();
  /** what a writable state of this adapter stands for, by its id without namespace */
  targets = /* @__PURE__ */ new Map();
  /** all ids below devices, scenes and automations that belong to something the cloud still has */
  known = /* @__PURE__ */ new Set();
  /** last written value by state id, to write changes only */
  written = /* @__PURE__ */ new Map();
  /** objects that were written in this run and what they looked like */
  objects = /* @__PURE__ */ new Map();
  constructor(options = {}) {
    super({ ...options, name: "aqara-cloud" });
    this.on("ready", this.onReady.bind(this));
    this.on("stateChange", this.onStateChange.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  async onReady() {
    await this.setState("info.connection", false, true);
    await this.writeObject(SESSION_ID, {
      type: "state",
      common: {
        name: "Access token expires",
        type: "number",
        role: "date",
        read: true,
        write: false
      },
      native: {}
    });
    await this.writeObject("refresh", {
      type: "state",
      common: {
        name: "Read devices, scenes and automations again",
        type: "boolean",
        role: "button",
        read: false,
        write: true
      },
      native: {}
    });
    for (const [id, name] of [
      ["devices", "Devices"],
      ["scenes", "Scenes"],
      ["automations", "Automations"]
    ]) {
      await this.writeObject(id, { type: "folder", common: { name }, native: {} });
    }
    const seconds = Number(this.config.pollInterval);
    const raw = this.config.pollInterval;
    if (raw === 0 || raw === "0") {
      this.pollMs = 0;
    } else {
      const valid = Number.isFinite(seconds) && seconds > 0;
      this.pollMs = (valid ? Math.min(Math.max(seconds, MIN_POLL_S), MAX_POLL_S) : DEFAULT_POLL_S) * 1e3;
    }
    const keys = this.keysOf(this.config);
    if (!keys) {
      this.log.warn("App ID, Key ID or App Key is missing: open the settings of the instance");
      return;
    }
    this.api = this.createApi(keys);
    await this.loadSession(keys);
    await this.subscribeStatesAsync("*");
    await this.setState(SESSION_ID, this.session?.expiresAt ?? null, true);
    if (!this.session) {
      this.log.warn("Not logged in: request a code in the settings of the instance and connect");
      return;
    }
    this.api.accessToken = this.session.accessToken;
    if (this.pollMs === 0) {
      this.log.info(
        'Polling is switched off (interval 0): everything is read once now and when "refresh" is pressed; the login is renewed every 29 days'
      );
    }
    this.runTick();
  }
  keysOf(data) {
    const keys = {
      region: clean(data.region),
      appId: clean(data.appId),
      keyId: clean(data.keyId),
      appKey: clean(data.appKey)
    };
    return import_aqara_api.REGIONS[keys.region] && keys.appId && keys.keyId && keys.appKey ? keys : void 0;
  }
  sameKeys(keys) {
    return JSON.stringify(this.keysOf(this.config)) === JSON.stringify(keys);
  }
  createApi(keys) {
    return new import_aqara_api.AqaraApi(keys, {
      delay: (ms) => this.delay(ms),
      onTokens: (tokens) => this.saveSession(keys, tokens)
    });
  }
  // ---------------------------------------------------------------- session
  /**
   * The tokens are stored per set of keys: a login with unsaved settings must not overwrite the running one.
   *
   * @param keys region, App ID and Key ID tell the sets apart
   */
  slot(keys) {
    return (0, import_node_crypto.createHash)("sha1").update(`${keys.region}|${keys.appId}|${keys.keyId}`).digest("hex").slice(0, 16);
  }
  async loadSession(keys) {
    try {
      const object = await this.getObjectAsync(SESSION_ID);
      const stored = object?.native?.sessions?.[this.slot(keys)];
      if (typeof stored !== "string" || !stored) {
        return;
      }
      const session = JSON.parse(this.decrypt(stored));
      if (session.accessToken && session.refreshToken && session.expiresAt && session.obtainedAt) {
        this.session = session;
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
  async saveSession(keys, tokens) {
    const now = Date.now();
    const seconds = Number(tokens.expiresIn);
    const session = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      obtainedAt: now,
      expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1e3
    };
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
  async dropSession() {
    this.session = void 0;
    if (this.api) {
      this.api.accessToken = "";
    }
    this.log.error("The login is no longer valid: request a new code in the settings of the instance and connect");
    try {
      const keys = this.keysOf(this.config);
      if (keys) {
        await this.extendObject(SESSION_ID, { native: { sessions: { [this.slot(keys)]: "" } } });
      }
      await this.setState(SESSION_ID, null, true);
      await this.setConnected(false);
    } catch (e) {
      this.log.warn(`The state of the login cannot be written: ${text(e)}`);
    }
  }
  /** Gets new tokens; several callers share one request. */
  renew() {
    const api = this.api;
    const session = this.session;
    if (!api || !session) {
      return Promise.reject(new import_aqara_api.AqaraError(-1, "config.auth.refreshToken", "not logged in"));
    }
    this.renewing ??= api.refresh(session.refreshToken).then(() => this.log.debug("Got new tokens")).finally(() => {
      this.renewing = void 0;
    });
    return this.renewing;
  }
  /**
   * Runs an action and repeats it once with new tokens if the cloud rejects the access token.
   *
   * @param action the calls to the cloud
   */
  async withToken(action) {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof import_aqara_api.AqaraError) || !import_aqara_api.CODES_ACCESS_TOKEN.includes(e.code) || !this.session) {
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
  async loginLost(e, since) {
    if (!(e instanceof import_aqara_api.AqaraError) || !TOKEN_CODES.includes(e.code)) {
      return false;
    }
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
  runTick(read = true) {
    if (this.busy) {
      this.again ||= read;
      return;
    }
    this.clearTimeout(this.timer);
    this.timer = void 0;
    this.busy = true;
    this.tick(read).catch((e) => this.log.error(`Reading from the cloud failed unexpectedly: ${text(e)}`)).finally(() => {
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
  async tick(read) {
    const session = this.session;
    if (!this.api || !session) {
      return;
    }
    const since = Date.now();
    try {
      const half = session.obtainedAt + (session.expiresAt - session.obtainedAt) / 2;
      const idle = session.expiresAt + REFRESH_VALID_MS - IDLE_MARGIN_MS;
      const due = this.pollMs === 0 ? Math.max(idle, half) : half;
      if (Date.now() > due) {
        await this.renew().catch((e) => {
          if (e instanceof import_aqara_api.AqaraError && TOKEN_CODES.includes(e.code)) {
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
      this.problem("");
      await this.setConnected(true);
    } catch (e) {
      if (this.unloaded || await this.loginLost(e, since)) {
        return;
      }
      if (e instanceof import_aqara_api.AqaraError && e.code === import_aqara_api.CODE_TOO_MANY) {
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
  problem(problem) {
    if (problem && problem !== this.lastProblem) {
      this.log.warn(`Reading from the cloud failed: ${problem}`);
    } else if (problem) {
      this.log.debug(`Reading from the cloud failed again: ${problem}`);
    } else if (this.lastProblem) {
      this.log.info("Reading from the cloud works again");
    }
    this.lastProblem = problem;
  }
  async setConnected(connected) {
    if (this.cloudOk !== connected) {
      this.cloudOk = connected;
      await this.setState("info.connection", connected, true);
    }
  }
  /**
   * Runs a call the adapter can live without: the answer "no permission" is logged and skipped, every other
   * error counts as a failed reading.
   *
   * @param what name of the things for the log
   * @param action the call
   */
  async optional(what, action) {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof import_aqara_api.AqaraError) || !CODES_NO_PERMISSION.includes(e.code)) {
        throw e;
      }
      this.log.debug(`The cloud does not list the ${what}: ${e.message}`);
      return void 0;
    }
  }
  async readStructure() {
    const api = this.api;
    const devices = await api.devices();
    for (const model of new Set(devices.map((device) => device.model))) {
      if (!this.models.has(model)) {
        const infos = await this.optional(`resources of ${model}`, () => api.resourceInfo(model)) ?? [];
        this.models.set(model, new Map(infos.map((info) => [info.resourceId, info])));
        this.log.debug(`${model} has ${infos.length} resources`);
      }
    }
    const scenes = await this.optional("scenes", () => api.scenes());
    const linkages = await this.optional("automations", () => api.linkages());
    const known = /* @__PURE__ */ new Set();
    const dids = new Set(devices.map((device) => device.did));
    this.deviceIds = (0, import_resources.safeIds)(devices.map((device) => device.did));
    const sceneIds = (0, import_resources.safeIds)((scenes ?? []).map((scene) => scene.sceneId));
    const linkageIds = (0, import_resources.safeIds)((linkages ?? []).map((linkage) => linkage.linkageId));
    for (const [id, target] of this.targets) {
      const stays = target.kind === "resource" ? dids.has(target.did) : target.kind === "scene" ? !scenes : !linkages;
      if (stays) {
        known.add(id);
      } else {
        this.targets.delete(id);
      }
    }
    for (const device of devices) {
      const base = this.deviceBase(device.did);
      await this.writeObject(base, {
        type: "device",
        common: {
          name: device.deviceName || device.model,
          statusStates: { offlineId: `${this.namespace}.${base}.unreach` }
        },
        native: { did: device.did, model: device.model, parentDid: device.parentDid }
      });
      await this.writeFixed(
        `${base}.unreach`,
        "Not reachable",
        "boolean",
        "indicator.maintenance.unreach",
        device.state !== 1
      );
      await this.writeFixed(`${base}.model`, "Model", "string", "info.model", device.model);
      await this.writeFixed(
        `${base}.firmware`,
        "Firmware",
        "string",
        "info.firmware",
        device.firmwareVersion ?? ""
      );
      known.add(`${base}.unreach`).add(`${base}.model`).add(`${base}.firmware`);
    }
    for (const scene of scenes ?? []) {
      const id = `scenes.${sceneIds.get(scene.sceneId)}`;
      await this.writeObject(id, {
        type: "state",
        common: {
          name: scene.name || scene.sceneId,
          type: "boolean",
          role: "button",
          read: false,
          write: true
        },
        native: { sceneId: scene.sceneId }
      });
      this.targets.set(id, { kind: "scene", sceneId: scene.sceneId });
      known.add(id);
    }
    for (const linkage of linkages ?? []) {
      const base = `automations.${linkageIds.get(linkage.linkageId)}`;
      const id = `${base}.enabled`;
      await this.writeObject(base, {
        type: "channel",
        common: { name: linkage.name || linkage.linkageId },
        native: { linkageId: linkage.linkageId }
      });
      await this.writeObject(id, {
        type: "state",
        common: { name: "Enabled", type: "boolean", role: "switch.enable", read: true, write: true },
        native: { linkageId: linkage.linkageId }
      });
      await this.writeValue(id, linkage.enable === 1);
      this.targets.set(id, { kind: "linkage", linkageId: linkage.linkageId });
      known.add(id);
    }
    this.devices = devices;
    this.known = known;
    this.structureAt = Date.now();
    this.structureDue = this.structureAt + STRUCTURE_MS;
    this.cleanupDue = true;
    this.cleanupSkip = [...scenes ? [] : ["scenes."], ...linkages ? [] : ["automations."]];
    this.log.debug(
      `Found ${devices.length} devices, ${scenes?.length ?? 0} scenes and ${linkages?.length ?? 0} automations`
    );
  }
  cleanupSkip = [];
  deviceBase(did) {
    return `devices.${this.deviceIds.get(did) ?? (0, import_resources.safeId)(did)}`;
  }
  async readValues() {
    const api = this.api;
    const models = new Map(this.devices.map((device) => [device.did, device.model]));
    const values = await api.resourceValues(this.devices.map((device) => device.did));
    for (const value of values) {
      const model = models.get(value.subjectId);
      if (model === void 0 || typeof value.value !== "string") {
        continue;
      }
      const info = this.models.get(model)?.get(value.resourceId);
      const id = await this.resourceState(value.subjectId, value.resourceId, info, value.value);
      const target = this.targets.get(id);
      if (target?.kind !== "resource") {
        continue;
      }
      let val = (0, import_resources.toStateValue)(target.mapping, value.value);
      if (val === null && value.value !== "" && target.mapping.kind !== "string") {
        const { name, desc } = target.mapping.common;
        const common = { name, type: "string", role: "text", read: true, write: false };
        if (desc !== void 0) {
          common.desc = desc;
        }
        target.mapping = { kind: "string", common };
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
  async resourceState(did, resourceId, info, sample) {
    const id = `${this.deviceBase(did)}.${(0, import_resources.resourceStateId)(resourceId)}`;
    if (!this.targets.has(id)) {
      const mapping = (0, import_resources.mapResource)(resourceId, info, sample);
      await this.writeResourceObject(id, mapping.common, { did, resourceId });
      this.targets.set(id, { kind: "resource", did, resourceId, mapping });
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
  async writeResourceObject(id, common, native) {
    const wanted = { type: "state", common, native };
    const object = await this.getObjectAsync(id);
    const stale = object?.type === "state" ? ["states", "min", "max", "unit", "desc"].filter(
      (key) => object.common[key] !== void 0 && (common[key] === void 0 || key === "states" && JSON.stringify(object.common[key]) !== JSON.stringify(common[key]))
    ) : [];
    if (object?.type !== "state" || stale.length === 0) {
      await this.writeObject(id, wanted);
      return;
    }
    for (const key of stale) {
      delete object.common[key];
    }
    Object.assign(object.common, common);
    Object.assign(object.native, native);
    await this.setObject(id, object);
    this.objects.set(id, JSON.stringify(wanted));
  }
  /**
   * Deletes objects of devices, scenes and automations the cloud no longer has: not at once, but when they were
   * missing in several readings in a row.
   */
  async cleanup() {
    const prefix = `${this.namespace}.`;
    const range = { startkey: prefix, endkey: `${prefix}\u9999` };
    const mine = (id) => ["devices.", "scenes.", "automations."].some((folder) => id.startsWith(folder)) && !this.cleanupSkip.some((folder) => id.startsWith(folder));
    const alive = this.devices.map((device) => `${this.deviceBase(device.did)}.`);
    const kept = [];
    const seen = /* @__PURE__ */ new Set();
    const longGone = (id) => {
      seen.add(id);
      const count = (this.missing.get(id) ?? 0) + 1;
      this.missing.set(id, count);
      return count >= CLEANUP_AFTER;
    };
    const states = await this.getObjectViewAsync("system", "state", range);
    for (const row of states.rows) {
      const id = row.id.slice(prefix.length);
      if (!mine(id) || this.known.has(id) || alive.some((device) => id.startsWith(device))) {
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
    for (const type of ["channel", "device"]) {
      const parents = await this.getObjectViewAsync("system", type, range);
      for (const row of parents.rows) {
        const id = row.id.slice(prefix.length);
        const gone = !alive.includes(`${id}.`) && !used.some((child) => child.startsWith(`${id}.`));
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
  async writeObject(id, object) {
    const json = JSON.stringify(object);
    if (this.objects.get(id) !== json) {
      await this.extendObject(id, object);
      this.objects.set(id, json);
    }
  }
  async writeFixed(id, name, type, role, value) {
    await this.writeObject(id, {
      type: "state",
      common: { name, type, role, read: true, write: false },
      native: {}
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
  async writeValue(id, val, ts, raw) {
    const key = `${ts ?? ""}|${raw ?? String(val)}`;
    if (this.written.get(id) === key) {
      return;
    }
    await this.setState(id, ts && ts > 0 ? { val, ack: true, ts } : { val, ack: true });
    this.written.set(id, key);
  }
  // ---------------------------------------------------------------- commands
  onStateChange(id, state) {
    if (!state || state.ack || !id.startsWith(`${this.namespace}.`)) {
      return;
    }
    const own = id.slice(this.namespace.length + 1);
    const since = Date.now();
    this.command(own, state).catch(async (e) => {
      this.log.warn(`${own} could not be set: ${text(e)}`);
      this.written.delete(own);
      if (own.startsWith("automations.")) {
        this.structureDue = 0;
      }
      try {
        await this.loginLost(e, since);
      } catch (inner) {
        this.log.warn(`The state of the login cannot be written: ${text(inner)}`);
      }
    });
  }
  async command(id, state) {
    if (id === "refresh") {
      if (!state.val) {
        return;
      }
      await this.setState(id, true, true);
      if (Date.now() - this.structureAt < MIN_REFRESH_MS) {
        this.log.debug("Everything was read a moment ago, refresh is ignored");
      } else if (this.session) {
        this.structureDue = 0;
        this.runTick();
      }
      return;
    }
    const api = this.api;
    if (!api || !this.session) {
      throw new Error("not logged in");
    }
    const target = this.targets.get(id);
    if (!target) {
      throw new Error("nothing of the cloud is known for this state at the moment");
    }
    if (target.kind === "scene") {
      if (state.val) {
        await this.withToken(() => api.runScene(target.sceneId));
        await this.setState(id, true, true);
      }
      return;
    }
    if (target.kind === "linkage") {
      const enable = !!state.val;
      await this.withToken(() => api.enableLinkage(target.linkageId, enable));
      this.written.delete(id);
      await this.setState(id, enable, true);
      return;
    }
    if (!target.mapping.common.write) {
      throw new Error("the resource is read-only");
    }
    if (target.mapping.common.role === "button" && !state.val) {
      return;
    }
    const value = (0, import_resources.toCloudValue)(target.mapping, state.val);
    if (value === void 0) {
      throw new Error("the value does not fit the resource");
    }
    await this.withToken(() => api.writeResource(target.did, target.resourceId, value));
    this.written.delete(id);
    await this.setState(id, state.val, true);
  }
  // ---------------------------------------------------------------- messages of the settings
  onMessage(obj) {
    if (!obj?.callback) {
      return;
    }
    this.answer(obj).catch((e) => this.replyOf(e)).then((reply) => this.sendTo(obj.from, obj.command, reply, obj.callback)).catch((e) => this.log.warn(`The settings could not be answered: ${text(e)}`));
  }
  replyOf(e) {
    if (!(e instanceof import_aqara_api.AqaraError)) {
      this.log.warn(`A request of the settings failed: ${text(e)}`);
      return { error: "cloudError", args: ["?"] };
    }
    if (e.code < 0) {
      return { error: "notReachable" };
    }
    if (CODES_KEYS.includes(e.code)) {
      return { error: "keysInvalid" };
    }
    if (CODES_AUTH_CODE.includes(e.code)) {
      return { error: "codeInvalid" };
    }
    this.log.warn(`A request of the settings failed: ${e.message}`);
    return { error: "cloudError", args: [String(e.code)] };
  }
  async answer(obj) {
    const data = obj.message && typeof obj.message === "object" ? obj.message : {};
    const keys = this.keysOf(data);
    if (!keys) {
      return { error: "missingKeys" };
    }
    const account = clean(data.account);
    const api = this.api && this.sameKeys(keys) ? this.api : this.createApi(keys);
    switch (obj.command) {
      case "checkKeys":
        return await api.keysAreValid() ? { result: "keysValid" } : { error: "keysInvalid" };
      case "requestCode":
        if (!account) {
          return { error: "missingAccount" };
        }
        await api.requestAuthCode(account);
        return { result: "codeRequested" };
      case "login": {
        const authCode = clean(data.authCode);
        if (!account) {
          return { error: "missingAccount" };
        }
        if (!authCode) {
          return { error: "missingCode" };
        }
        await api.login(account, authCode);
        if (api !== this.api || !this.session) {
          return { result: "loggedInSave" };
        }
        this.loginAt = Date.now();
        this.structureDue = 0;
        this.runTick();
        return { result: "loggedIn" };
      }
      default:
        return { error: "cloudError", args: ["?"] };
    }
  }
  onUnload(callback) {
    try {
      this.unloaded = true;
      this.clearTimeout(this.timer);
      this.api?.stop();
      this.setState("info.connection", false, true).catch(() => void 0);
    } finally {
      callback();
    }
  }
}
if (require.main !== module) {
  module.exports = (options) => new AqaraCloud(options);
} else {
  (() => new AqaraCloud())();
}
//# sourceMappingURL=main.js.map
