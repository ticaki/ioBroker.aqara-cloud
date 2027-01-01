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
var resources_exports = {};
__export(resources_exports, {
  deviceName: () => deviceName,
  mapResource: () => mapResource,
  resourceName: () => resourceName,
  resourceStateId: () => resourceStateId,
  safeId: () => safeId,
  safeIds: () => safeIds,
  toCloudValue: () => toCloudValue,
  toStateValue: () => toStateValue
});
module.exports = __toCommonJS(resources_exports);
var import_node_crypto = require("node:crypto");
const ACCESS_WRITE = 4;
const MAX_DESCRIPTION = 200;
const KNOWN_RESOURCES = {
  // battery level in percent (AqaraBridge "battery")
  "8.0.2001": [{ kind: "number", role: "value.battery", unit: "%" }],
  // battery voltage (AqaraBridge "voltage")
  "8.0.2008": [{ kind: "number", role: "value" }],
  // "WiFi signal strength", -100 to 0 (query.resource.info), claims to be writable
  "8.0.2026": [{ kind: "number", role: "value.rssi", unit: "dBm" }],
  // "The device is offline", 0 offline, 1 online (query.resource.info), claims to be writable
  // The name says offline while 1 means online, so the value is inverted to fit the name. The role stays general:
  // the adapter has a state unreach of its own for every device, and a detailed role may be used once per device.
  "8.0.2045": [{ kind: "boolean", role: "indicator", invert: true }],
  // AqaraBridge "temperature" and "humidity"; other models use 0.1.85 for smoke or gas
  "0.1.85": [{ name: /temperature/i, kind: "number", role: "value" }],
  "0.2.85": [{ name: /humidity/i, kind: "number", role: "value" }],
  // AqaraBridge "pressure" or "illumination", depending on the model
  "0.3.85": [
    { name: /pressure/i, kind: "number", role: "value" },
    { name: /illumina|lux/i, kind: "number", role: "value.brightness", unit: "lux" }
  ],
  // "Illuminance" of the presence sensor FP2 (query.resource.info)
  "0.4.85": [{ name: /illumina|lux/i, kind: "number", role: "value.brightness", unit: "lux" }],
  // Presence of the whole room (FP2) and motion (motion sensors). A detailed role may be used once per device, so
  // the up to 30 detection areas of an FP2 (3.1.85 to 3.30.85) keep the general role "sensor".
  "3.51.85": [{ name: /presence/i, kind: "boolean", role: "sensor.presence" }],
  "3.1.85": [{ name: /motion|movement/i, kind: "boolean", role: "sensor.motion" }],
  // AqaraBridge "toggle" of plugs and switches
  "4.1.85": [{ name: /switch|plug|channel/i, kind: "boolean", role: "sensor.switch", writeRole: "switch" }]
};
function safeId(raw) {
  const id = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  if (/^[A-Za-z0-9.-]+$/.test(raw)) {
    return id;
  }
  return `${id}-${(0, import_node_crypto.createHash)("sha1").update(raw).digest("hex").slice(0, 8)}`;
}
function safeIds(raws) {
  const count = /* @__PURE__ */ new Map();
  for (const raw of new Set(raws)) {
    const key = safeId(raw).toLowerCase();
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const ids = /* @__PURE__ */ new Map();
  for (const raw of raws) {
    const id = safeId(raw);
    const clash = (count.get(id.toLowerCase()) ?? 0) > 1;
    ids.set(raw, clash ? `${id}-${(0, import_node_crypto.createHash)("sha1").update(raw).digest("hex").slice(0, 8)}` : id);
  }
  return ids;
}
function resourceStateId(resourceId) {
  return resourceId.replace(/[^A-Za-z0-9_-]/g, "_");
}
function toNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : void 0;
  }
  if (typeof value !== "string" || !value.trim()) {
    return void 0;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : void 0;
}
function parseEnums(text) {
  let parsed;
  try {
    parsed = JSON.parse(text || "null");
  } catch {
    return void 0;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return void 0;
  }
  const states = {};
  for (const [name, value] of Object.entries(parsed)) {
    const number = toNumber(value);
    if (number === void 0) {
      return void 0;
    }
    states[String(number)] = name;
  }
  return Object.keys(states).length ? states : void 0;
}
function isJson(text) {
  if (!/^\s*[[{]/.test(text)) {
    return false;
  }
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
function fromSample(sample) {
  if (sample === void 0) {
    return { kind: "string", role: "state" };
  }
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(sample) && Math.abs(Number(sample)) <= Number.MAX_SAFE_INTEGER) {
    return { kind: "number", role: "value" };
  }
  return { kind: "string", role: isJson(sample) ? "json" : "text" };
}
function isSetting(resourceId, name) {
  return /^(14|8\.0)\./.test(resourceId) || /setting|sensitivity|do not disturb|indicator|installation|delay|(function|reporting|statistics) switch/i.test(
    name
  );
}
function mapResource(resourceId, info, sample) {
  const name = info?.name?.trim() || resourceId;
  const writable = ((info?.access ?? 0) & ACCESS_WRITE) !== 0;
  const common = { name, type: "string", role: "state", read: true, write: writable };
  const description = info?.description?.replace(/\s+/g, " ").trim();
  if (description && description !== name) {
    common.desc = description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION - 1)}\u2026` : description;
  }
  const unit = typeof info?.unit === "string" ? info.unit.trim() : "";
  if (unit && unit.length <= 10 && toNumber(unit) === void 0) {
    common.unit = unit;
  }
  const states = parseEnums(info?.enums);
  const min = toNumber(info?.minValue);
  const max = toNumber(info?.maxValue);
  const known = KNOWN_RESOURCES[resourceId]?.find((entry) => !entry.name || entry.name.test(info?.name ?? ""));
  const setting = isSetting(resourceId, name) ? ".setting" : "";
  let kind;
  if (known) {
    kind = known.kind;
    common.write = writable && !!known.writeRole;
    common.role = common.write ? known.writeRole : known.role;
    if (known.unit) {
      common.unit = known.unit;
    }
  } else if (writable && states && Object.keys(states).join() === "1") {
    kind = "boolean";
    common.role = "button";
    common.read = false;
  } else if (states && Object.keys(states).sort().join() === "0,1") {
    kind = "boolean";
    common.role = writable ? `switch${setting}` : "sensor";
  } else if (states || min !== void 0 || max !== void 0) {
    kind = "number";
    common.role = writable ? `level${setting}` : "value";
    if (states) {
      common.states = states;
    }
  } else {
    const guess = fromSample(sample);
    kind = guess.kind;
    common.role = writable && kind === "number" ? `level${setting}` : guess.role;
  }
  common.type = kind;
  if (kind === "number" && !common.states && !(min !== void 0 && max !== void 0 && min >= max)) {
    if (min !== void 0) {
      common.min = min;
    }
    if (max !== void 0) {
      common.max = max;
    }
  }
  return known?.invert ? { common, kind, invert: true } : { common, kind };
}
function resourceName(resourceId, current, wanted) {
  const empty = typeof current === "string" ? !current.trim() : !current || Object.keys(current).length === 0;
  return empty || current === resourceId ? wanted : current;
}
function deviceName(current, previous, wanted) {
  const empty = typeof current === "string" ? !current.trim() : !current || Object.keys(current).length === 0;
  return empty || current === previous ? wanted : current;
}
function toStateValue(mapping, raw) {
  switch (mapping.kind) {
    case "boolean":
      if (raw !== "0" && raw !== "1") {
        return null;
      }
      return raw === "1" !== !!mapping.invert;
    case "number":
      return toNumber(raw) ?? null;
    default:
      return raw;
  }
}
function toCloudValue(mapping, value) {
  const { kind, common } = mapping;
  if (kind === "boolean") {
    if (typeof value !== "boolean") {
      return void 0;
    }
    return value !== !!mapping.invert ? "1" : "0";
  }
  if (kind === "string") {
    return typeof value === "string" ? value : void 0;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return void 0;
  }
  if (common.min !== void 0 && value < common.min || common.max !== void 0 && value > common.max) {
    return void 0;
  }
  const text = String(value);
  return typeof common.states === "object" && !Object.hasOwn(common.states, text) ? void 0 : text;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  deviceName,
  mapResource,
  resourceName,
  resourceStateId,
  safeId,
  safeIds,
  toCloudValue,
  toStateValue
});
//# sourceMappingURL=resources.js.map
