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
var import_fp2_local = require("./lib/fp2-local");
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
const FP2_ID = "info.localDevices";
const FP2_MODEL = "lumi.motion.agl001";
const FP2_RETRY_MS = 5e3;
const FP2_RETRY_MAX_MS = 3e5;
const FP2_DISCOVER_MS = 2500;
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
  /** the locally coupled FP2 sensors by serial number */
  fp2 = /* @__PURE__ */ new Map();
  localStarted = false;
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
    await this.writeObject(FP2_ID, {
      type: "state",
      common: {
        name: "Locally coupled FP2 sensors",
        type: "string",
        role: "json",
        read: true,
        write: false
      },
      native: {}
    });
    await this.loadCouplings();
    await this.subscribeStatesAsync("*");
    const keys = this.keysOf(this.config);
    if (!keys) {
      this.log.warn("App ID, Key ID or App Key is missing: open the settings of the instance");
      this.startLocal();
      return;
    }
    this.api = this.createApi(keys);
    await this.loadSession(keys);
    await this.setState(SESSION_ID, this.session?.expiresAt ?? null, true);
    if (!this.session) {
      this.log.warn("Not logged in: request a code in the settings of the instance and connect");
      this.startLocal();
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
      this.startLocal();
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
    for (const coupling of this.fp2.values()) {
      dids.add((0, import_fp2_local.fp2Did)(coupling.serialNumber));
    }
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
      await this.writeDevice(
        base,
        device.deviceName || device.model,
        { statusStates: { offlineId: `${this.namespace}.${base}.unreach` } },
        { did: device.did, model: device.model, parentDid: device.parentDid }
      );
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
      await this.applyValue(value.subjectId, model, value.resourceId, value.value, value.timeStamp);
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
   * Writes one value of a resource to its state, which is created if it is missing.
   *
   * @param did id of the device
   * @param model model of the device, to find the description of the resource
   * @param resourceId id of the resource
   * @param raw the value as the cloud or the sensor sent it
   * @param ts time of the value in ms, if known
   */
  async applyValue(did, model, resourceId, raw, ts) {
    const info = this.models.get(model)?.get(resourceId);
    const id = await this.resourceState(did, resourceId, info, raw);
    const target = this.targets.get(id);
    if (target?.kind !== "resource") {
      return;
    }
    let val = (0, import_resources.toStateValue)(target.mapping, raw);
    if (val === null && raw !== "" && target.mapping.kind !== "string") {
      const { name, desc } = target.mapping.common;
      const common = { name, type: "string", role: "text", read: true, write: false };
      if (desc !== void 0) {
        common.desc = desc;
      }
      target.mapping = { kind: "string", common };
      await this.writeResourceObject(id, common, { did: target.did, resourceId: target.resourceId });
      val = raw;
    }
    await this.writeValue(id, val, ts, raw);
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
   * The name is the exception: one the user gave the state stays, see resourceName.
   *
   * @param id id without namespace
   * @param common what the state looks like now
   * @param native ids of the device and the resource
   */
  async writeResourceObject(id, common, native) {
    const object = await this.getObjectAsync(id);
    common = { ...common, name: (0, import_resources.resourceName)(native.resourceId, object?.common?.name, common.name) };
    const wanted = { type: "state", common, native };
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
    const alive = [
      ...this.devices.map((device) => device.did),
      ...[...this.fp2.values()].map((coupling) => (0, import_fp2_local.fp2Did)(coupling.serialNumber))
    ].map((did) => `${this.deviceBase(did)}.`);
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
  /**
   * Writes the object of a device. Its name comes from the cloud, but a name the user gave the object stays: the
   * name of the cloud is kept in native, and only an object that still carries it follows the cloud.
   *
   * @param id id without namespace
   * @param name name of the device in the cloud
   * @param common what else belongs in common
   * @param native did, model and the like
   */
  async writeDevice(id, name, common, native) {
    const json = JSON.stringify({ name, common, native });
    if (this.objects.get(id) === json) {
      return;
    }
    const object = await this.getObjectAsync(id);
    await this.extendObject(id, {
      type: "device",
      common: { ...common, name: (0, import_resources.deviceName)(object?.common?.name, object?.native?.name, name) },
      native: { ...native, name }
    });
    this.objects.set(id, json);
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
    switch (obj.command) {
      // the local coupling needs neither keys nor a login
      case "fp2List":
        return this.listFp2();
      case "fp2Couple":
        return this.coupleFp2(clean(data.ip), clean(data.token));
      case "fp2Uncouple":
        return this.uncoupleFp2(clean(data.ip));
    }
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
  // ---------------------------------------------------------------- FP2: local interface
  async loadCouplings() {
    try {
      const object = await this.getObjectAsync(FP2_ID);
      const stored = object?.native?.devices;
      if (!stored || typeof stored !== "object") {
        return;
      }
      for (const [serialNumber, entry] of Object.entries(stored)) {
        const token = clean(entry?.token);
        const ip = clean(entry?.ip);
        if (token && ip) {
          this.fp2.set(serialNumber, {
            serialNumber,
            ip,
            label: clean(entry.label),
            token: this.decrypt(token),
            failures: 0,
            stopped: false,
            queue: Promise.resolve()
          });
        }
      }
    } catch (e) {
      this.log.error(`The locally coupled FP2 sensors cannot be read: ${text(e)}`);
    }
  }
  /**
   * Stores the couplings. The tokens exist nowhere else: a sensor hands its token out only once.
   *
   * @param removed serial number of a sensor that was uncoupled
   */
  async saveCouplings(removed) {
    const devices = {};
    if (removed) {
      devices[removed] = { ip: "", label: "", token: "" };
    }
    const list = [];
    for (const { serialNumber, ip, label, token } of this.fp2.values()) {
      devices[serialNumber] = { ip, label, token: this.encrypt(token) };
      list.push({ serialNumber, ip, label });
    }
    await this.extendObject(FP2_ID, { native: { devices } });
    await this.setState(FP2_ID, JSON.stringify(list), true);
  }
  /** Opens the local connections once; before that the cloud had its chance to describe the resources. */
  startLocal() {
    if (this.localStarted || this.unloaded) {
      return;
    }
    this.localStarted = true;
    for (const coupling of this.fp2.values()) {
      this.connectLocal(coupling);
    }
  }
  nameOf(coupling) {
    return `FP2 ${coupling.label || ""} (\u2026${coupling.serialNumber.slice(-4)})`.replace("  ", " ");
  }
  connectLocal(coupling) {
    if (this.unloaded || coupling.stopped || !this.localStarted) {
      return;
    }
    this.clearTimeout(coupling.timer);
    coupling.timer = void 0;
    this.openLocal(coupling).catch((e) => this.localLost(coupling, e));
  }
  async openLocal(coupling) {
    const client = new import_fp2_local.Fp2Client(coupling.ip);
    const did = (0, import_fp2_local.fp2Did)(coupling.serialNumber);
    const base = this.deviceBase(did);
    if (!this.devices.some((device) => device.did === did)) {
      await this.writeDevice(base, coupling.label || "FP2", {}, { did, model: FP2_MODEL });
    }
    await this.writeObject(`${base}.localConnected`, {
      type: "state",
      common: { name: "Local connection", type: "boolean", role: "indicator", read: true, write: false },
      native: {}
    });
    coupling.stream = client.listen(
      coupling.token,
      (changed, time) => this.enqueueLocal(coupling, () => this.localValues(coupling, changed, time)),
      (error) => this.localLost(coupling, error),
      () => this.enqueueLocal(coupling, async () => {
        const values = await client.attributes(coupling.token);
        if (this.unloaded || coupling.stopped) {
          return;
        }
        await this.localValues(coupling, values, 0);
        this.log.info(
          `${this.nameOf(coupling)} is connected locally${coupling.failures > 0 ? " again" : ""}`
        );
        coupling.failures = 0;
        await this.writeValue(`${base}.localConnected`, true);
      })
    );
  }
  /**
   * Runs the steps of one sensor one after the other, in the order they were asked for.
   *
   * @param coupling the sensor
   * @param step reads or writes values
   */
  enqueueLocal(coupling, step) {
    coupling.queue = coupling.queue.then(step).catch((e) => {
      if (e instanceof import_fp2_local.Fp2Error) {
        this.localLost(coupling, e);
      } else {
        this.log.warn(`A value of ${this.nameOf(coupling)} could not be written: ${text(e)}`);
      }
    });
  }
  async localValues(coupling, values, time) {
    const did = (0, import_fp2_local.fp2Did)(coupling.serialNumber);
    for (const [resourceId, raw] of Object.entries(values)) {
      await this.applyValue(did, FP2_MODEL, resourceId, raw, time > 0 ? time : void 0);
    }
  }
  /**
   * Handles a local connection that failed or ended: tries again later, unless the sensor rejects the token.
   *
   * @param coupling the sensor
   * @param error why the connection ended, missing if the sensor closed it
   */
  localLost(coupling, error) {
    coupling.stream?.close();
    coupling.stream = void 0;
    if (this.unloaded || coupling.stopped) {
      return;
    }
    const base = this.deviceBase((0, import_fp2_local.fp2Did)(coupling.serialNumber));
    this.writeValue(`${base}.localConnected`, false).catch(() => void 0);
    if (error instanceof import_fp2_local.Fp2Error && error.status === import_fp2_local.FP2_STATUS_BAD_TOKEN) {
      coupling.stopped = true;
      this.log.error(
        `${this.nameOf(coupling)} rejects the stored token: it was reset or uncoupled elsewhere. Uncouple it in the settings of the instance and couple it again`
      );
      return;
    }
    coupling.failures++;
    const reason = error === void 0 ? "the sensor closed the connection" : text(error);
    if (coupling.failures === 1) {
      this.log.warn(`The local connection to ${this.nameOf(coupling)} is lost: ${reason}`);
    } else {
      this.log.debug(`The local connection to ${this.nameOf(coupling)} failed again: ${reason}`);
    }
    const wait = Math.min(FP2_RETRY_MS * 2 ** Math.min(coupling.failures - 1, 10), FP2_RETRY_MAX_MS);
    coupling.timer = this.setTimeout(() => {
      coupling.timer = void 0;
      const look = coupling.failures % 3 === 0 ? this.relocate(coupling) : Promise.resolve();
      look.catch((e) => this.log.debug(`Looking for ${this.nameOf(coupling)} failed: ${text(e)}`)).finally(
        () => this.connectLocal(coupling)
      );
    }, wait);
  }
  /**
   * Looks in the network whether the sensor has a new address and stores it.
   *
   * @param coupling the sensor
   */
  async relocate(coupling) {
    const found = await (0, import_fp2_local.discoverFp2)(FP2_DISCOVER_MS, { delay: (ms) => this.delay(ms) });
    const match = found.find((sensor) => sensor.serialNumber.toUpperCase() === coupling.serialNumber);
    if (match && match.ip !== coupling.ip) {
      this.log.info(`${this.nameOf(coupling)} has a new address`);
      coupling.ip = match.ip;
      await this.saveCouplings();
    }
  }
  stopLocal(coupling) {
    coupling.stopped = true;
    this.clearTimeout(coupling.timer);
    coupling.timer = void 0;
    coupling.stream?.close();
    coupling.stream = void 0;
  }
  /** The sensors for the selection in the settings: the coupled ones and those that answer in the network. */
  async listFp2() {
    const rows = /* @__PURE__ */ new Map();
    for (const { serialNumber, ip, label } of this.fp2.values()) {
      rows.set(serialNumber, { label: `${label || "FP2"} ${serialNumber} (${ip}) - coupled`, value: ip });
    }
    try {
      for (const sensor of await (0, import_fp2_local.discoverFp2)(FP2_DISCOVER_MS, { delay: (ms) => this.delay(ms) })) {
        const serialNumber = sensor.serialNumber.toUpperCase();
        if (!rows.has(serialNumber)) {
          rows.set(serialNumber, { label: `FP2 ${serialNumber} (${sensor.ip})`, value: sensor.ip });
        }
      }
    } catch (e) {
      this.log.debug(`Looking for FP2 sensors failed: ${text(e)}`);
    }
    this.log.debug(`The settings ask for FP2 sensors: ${rows.size} to choose from`);
    return [...rows.values()];
  }
  /**
   * Couples an FP2. Only called from the settings, after the user confirmed the warning there.
   *
   * @param ip address of the sensor
   * @param kept a token the user kept from an earlier coupling, or empty
   */
  async coupleFp2(ip, kept) {
    if (!/^[0-9a-zA-Z.:-]+$/.test(ip)) {
      return { error: "fp2Missing" };
    }
    const client = new import_fp2_local.Fp2Client(ip);
    let serialNumber;
    let label;
    try {
      const info = await client.info();
      serialNumber = clean(info.serialNumber).toUpperCase();
      label = clean(info.label);
    } catch {
      return { error: "fp2NotReachable" };
    }
    if (!serialNumber) {
      return { error: "fp2NotReachable" };
    }
    const existing = this.fp2.get(serialNumber);
    let token = kept || existing?.token || "";
    try {
      if (token) {
        await client.attributes(token);
      } else {
        token = await client.requestToken();
      }
    } catch (e) {
      const status = e instanceof import_fp2_local.Fp2Error ? e.status : -1;
      if (status === import_fp2_local.FP2_STATUS_ALREADY_COUPLED) {
        return { error: "fp2AlreadyCoupled" };
      }
      return { error: status === import_fp2_local.FP2_STATUS_BAD_TOKEN ? "fp2BadToken" : "fp2NotReachable" };
    }
    if (existing) {
      this.stopLocal(existing);
    }
    const coupling = {
      serialNumber,
      ip,
      label,
      token,
      failures: 0,
      stopped: false,
      queue: Promise.resolve()
    };
    this.fp2.set(serialNumber, coupling);
    try {
      await this.saveCouplings();
    } catch (e) {
      this.log.error(
        `The token of ${this.nameOf(coupling)} cannot be stored, the coupling is undone: ${text(e)}`
      );
      this.fp2.delete(serialNumber);
      if (!kept && !existing) {
        await client.release(token).catch(() => void 0);
      }
      return { error: "cloudError", args: ["?"] };
    }
    this.log.warn(
      `${this.nameOf(coupling)} at ${ip} is coupled locally${kept ? " with a token that was kept" : ""}. Its token is stored in the objects of this instance: uncouple it before you delete the instance`
    );
    this.connectLocal(coupling);
    return { result: "fp2Coupled" };
  }
  /**
   * Gives the token of an FP2 back, so the sensor can be coupled again, here or elsewhere.
   *
   * @param ip address of the sensor, as chosen in the settings
   */
  async uncoupleFp2(ip) {
    if (!ip) {
      return { error: "fp2Missing" };
    }
    let coupling = [...this.fp2.values()].find((entry) => entry.ip === ip);
    if (!coupling && /^[0-9a-zA-Z.:-]+$/.test(ip)) {
      const info = await new import_fp2_local.Fp2Client(ip).info().catch(() => void 0);
      coupling = this.fp2.get(clean(info?.serialNumber).toUpperCase());
    }
    if (!coupling) {
      return { error: "fp2NotCoupled" };
    }
    this.stopLocal(coupling);
    try {
      await new import_fp2_local.Fp2Client(coupling.ip).release(coupling.token);
    } catch (e) {
      if (!(e instanceof import_fp2_local.Fp2Error) || e.status !== import_fp2_local.FP2_STATUS_BAD_TOKEN) {
        coupling.stopped = false;
        this.connectLocal(coupling);
        this.log.warn(
          `${this.nameOf(coupling)} could not be uncoupled, it does not answer: the token stays stored`
        );
        return { error: "fp2UncoupleFailed" };
      }
      this.log.warn(`${this.nameOf(coupling)} no longer knows the stored token, it is removed here`);
    }
    this.fp2.delete(coupling.serialNumber);
    await this.saveCouplings(coupling.serialNumber);
    const base = this.deviceBase((0, import_fp2_local.fp2Did)(coupling.serialNumber));
    await this.writeValue(`${base}.localConnected`, false);
    this.log.warn(`${this.nameOf(coupling)} is uncoupled: its token is given back and removed from this instance`);
    return { result: "fp2Uncoupled" };
  }
  onUnload(callback) {
    try {
      this.unloaded = true;
      this.clearTimeout(this.timer);
      for (const coupling of this.fp2.values()) {
        this.stopLocal(coupling);
      }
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
