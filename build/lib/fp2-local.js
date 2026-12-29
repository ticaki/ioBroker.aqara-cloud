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
var fp2_local_exports = {};
__export(fp2_local_exports, {
  AQARA_LIFE_CA: () => AQARA_LIFE_CA,
  FP2_STATUS_ALREADY_COUPLED: () => FP2_STATUS_ALREADY_COUPLED,
  FP2_STATUS_BAD_TOKEN: () => FP2_STATUS_BAD_TOKEN,
  Fp2Client: () => Fp2Client,
  Fp2Error: () => Fp2Error,
  buildQuery: () => buildQuery,
  discoverFp2: () => discoverFp2,
  fp2Did: () => fp2Did,
  parseAnswer: () => parseAnswer,
  sseParser: () => sseParser
});
module.exports = __toCommonJS(fp2_local_exports);
var import_node_dgram = require("node:dgram");
var import_node_https = require("node:https");
var import_node_string_decoder = require("node:string_decoder");
const AQARA_LIFE_CA = `-----BEGIN CERTIFICATE-----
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
const FP2_STATUS_ALREADY_COUPLED = 403;
const FP2_STATUS_BAD_TOKEN = 401;
class Fp2Error extends Error {
  /**
   * @param status HTTP status, or -1: not reachable, timeout or an answer that is not the expected JSON
   * @param path path of the request
   * @param detail what went wrong, without secrets
   */
  constructor(status, path, detail) {
    super(`FP2 error at ${path}: ${detail}`);
    this.status = status;
    this.name = "Fp2Error";
  }
  status;
}
function fp2Did(serialNumber) {
  return `lumi1.${serialNumber.toLowerCase()}`;
}
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function toValues(data) {
  const values = {};
  let time = 0;
  for (const [key, value] of Object.entries(data)) {
    if (key === "time") {
      const ms = Number(value);
      time = Number.isFinite(ms) ? ms : 0;
    } else if (typeof value === "string") {
      values[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      values[key] = String(value);
    }
  }
  return { values, time };
}
function sseParser(onData) {
  const decoder = new import_node_string_decoder.StringDecoder("utf8");
  let rest = "";
  let data = [];
  return (chunk) => {
    rest += typeof chunk === "string" ? chunk : decoder.write(chunk);
    const held = rest.endsWith("\r") ? "\r" : "";
    const lines = (held ? rest.slice(0, -1) : rest).split(/\r\n|\n|\r/);
    rest = (lines.pop() ?? "") + held;
    for (const line of lines) {
      if (line === "") {
        if (data.length > 0) {
          const text = data.join("\n");
          data = [];
          onData(text);
        }
      } else if (line.startsWith("data:")) {
        data.push(line.slice(line.charAt(5) === " " ? 6 : 5));
      }
    }
  };
}
const STREAM = "text/event-stream";
class Fp2Client {
  /**
   * @param ip address of the sensor
   * @param options timeout, port and the replacement of https.request
   */
  constructor(ip, options = {}) {
    this.ip = ip;
    this.timeout = options.timeout ?? 8e3;
    this.port = options.port ?? 443;
    this.request = options.request ?? ((o) => (0, import_node_https.request)(o));
  }
  ip;
  timeout;
  port;
  request;
  open(path, token, accept) {
    const headers = { Accept: accept, "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (accept === STREAM) {
      headers.Connection = "keep-alive";
    }
    return this.request({
      host: this.ip,
      port: this.port,
      path,
      method: "GET",
      headers,
      timeout: this.timeout,
      ca: AQARA_LIFE_CA,
      rejectUnauthorized: true,
      // the certificate is made out to *.aqaralife.kr, the sensor is addressed by its IP
      checkServerIdentity: () => void 0,
      agent: false
    });
  }
  /**
   * Sends one request and resolves with the body.
   *
   * @param path path of the request
   * @param token token of the sensor, if the path needs one
   * @param headersOnly true: resolves with '' as soon as a status 2xx is there
   */
  get(path, token, headersOnly = false) {
    return new Promise((resolve, reject) => {
      let done = false;
      let req;
      const finish = (error, body = "") => {
        if (done) {
          return;
        }
        done = true;
        req?.destroy();
        if (error) {
          reject(error);
        } else {
          resolve(body);
        }
      };
      try {
        req = this.open(path, token, "application/json");
      } catch {
        finish(new Fp2Error(-1, path, "sensor not reachable"));
        return;
      }
      req.on("timeout", () => finish(new Fp2Error(-1, path, "timeout")));
      req.on("error", () => finish(new Fp2Error(-1, path, "sensor not reachable")));
      req.on("close", () => finish(new Fp2Error(-1, path, "connection lost")));
      req.on("response", (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 299) {
          finish(new Fp2Error(status, path, `HTTP ${status}`));
          return;
        }
        if (headersOnly) {
          finish();
          return;
        }
        const decoder = new import_node_string_decoder.StringDecoder("utf8");
        let body = "";
        res.on("data", (chunk) => {
          body += typeof chunk === "string" ? chunk : decoder.write(chunk);
        });
        res.on("end", () => finish(void 0, body + decoder.end()));
        res.on("error", () => finish(new Fp2Error(-1, path, "connection lost")));
      });
      req.end();
    });
  }
  async json(path, token) {
    const body = await this.get(path, token);
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      data = void 0;
    }
    if (!isObject(data)) {
      throw new Fp2Error(-1, path, "answer is not JSON");
    }
    return data;
  }
  /** What the sensor tells about itself; needs no token. */
  async info() {
    const data = await this.json("/info");
    if (typeof data.serialNumber !== "string" || !data.serialNumber) {
      throw new Fp2Error(-1, "/info", "answer has no serial number");
    }
    const text = (value) => typeof value === "string" ? value : "";
    return {
      serialNumber: data.serialNumber.toUpperCase(),
      label: text(data.label),
      modelName: text(data.modelName),
      firmwareVersion: text(data.firmwareVersion)
    };
  }
  /**
   * Asks the sensor for its token. The sensor hands it out once; later it answers 403
   * (FP2_STATUS_ALREADY_COUPLED) until release() was called or the sensor was reset.
   */
  async requestToken() {
    const data = await this.json("/authcode");
    if (typeof data.token !== "string" || !data.token) {
      throw new Fp2Error(-1, "/authcode", "answer has no token");
    }
    return data.token;
  }
  /**
   * Gives the token back, so that the sensor hands out a new one. Any status 2xx counts as success.
   *
   * @param token token of the sensor
   */
  async release(token) {
    await this.get("/remove", token, true);
  }
  /**
   * The current values of the sensor: resource id -> value as text, without the field "time".
   *
   * @param token token of the sensor
   */
  async attributes(token) {
    return toValues(await this.json("/attr", token)).values;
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
  listen(token, onValues, onClose, onOpen) {
    const path = "/status";
    let done = false;
    let req;
    const finish = (error) => {
      if (done) {
        return;
      }
      done = true;
      req?.destroy();
      onClose(error);
    };
    const stream = {
      close: () => {
        done = true;
        req?.destroy();
      }
    };
    try {
      req = this.open(path, token, STREAM);
    } catch {
      void Promise.resolve().then(() => finish(new Fp2Error(-1, path, "sensor not reachable")));
      return stream;
    }
    const request = req;
    request.on("socket", (socket) => {
      socket.setKeepAlive?.(true, 3e4);
    });
    request.on("timeout", () => finish(new Fp2Error(-1, path, "timeout")));
    request.on("error", () => finish(new Fp2Error(-1, path, "sensor not reachable")));
    request.on("close", () => finish(new Fp2Error(-1, path, "connection lost")));
    request.on("response", (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status > 299) {
        finish(new Fp2Error(status, path, `HTTP ${status}`));
        return;
      }
      request.setTimeout(0);
      onOpen?.();
      const parse = sseParser((text) => {
        let data;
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
      res.on("data", (chunk) => {
        if (!done) {
          parse(chunk);
        }
      });
      res.on("end", () => finish());
      res.on("error", () => finish(new Fp2Error(-1, path, "connection lost")));
    });
    request.end();
    return stream;
  }
}
const MDNS_GROUP = "224.0.0.251";
const MDNS_PORT = 5353;
const SERVICE = "_aqara-fp2._tcp.local";
const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
function buildQuery() {
  const parts = [Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const label of "_Aqara-FP2._tcp.local".split(".")) {
    parts.push(Buffer.from([label.length]), Buffer.from(label, "ascii"));
  }
  parts.push(Buffer.from([0, 0, TYPE_PTR, 0, 1]));
  return Buffer.concat(parts);
}
function readName(packet, start) {
  const labels = [];
  let offset = start;
  let next = -1;
  for (let hops = 0; hops < 128; hops++) {
    const length = packet.readUInt8(offset);
    if (length === 0) {
      return { name: labels.join(".").toLowerCase(), next: next < 0 ? offset + 1 : next };
    }
    if ((length & 192) === 192) {
      if (next < 0) {
        next = offset + 2;
      }
      offset = packet.readUInt16BE(offset) & 16383;
    } else if (length > 63 || offset + 1 + length > packet.length) {
      throw new RangeError("broken name");
    } else {
      labels.push(packet.toString("utf8", offset + 1, offset + 1 + length));
      offset += 1 + length;
    }
  }
  throw new RangeError("name too long");
}
function parseAnswer(packet) {
  try {
    if ((packet.readUInt16BE(2) & 32768) === 0) {
      return [];
    }
    const questions = packet.readUInt16BE(4);
    const count = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
    let offset = 12;
    for (let i = 0; i < questions; i++) {
      offset = readName(packet, offset).next + 4;
    }
    const records = [];
    for (let i = 0; i < count; i++) {
      const { name, next } = readName(packet, offset);
      const type = packet.readUInt16BE(next);
      const ttl = packet.readUInt32BE(next + 4);
      const length = packet.readUInt16BE(next + 8);
      const data = next + 10;
      offset = data + length;
      if (offset > packet.length) {
        throw new RangeError("broken record");
      }
      if (type === TYPE_PTR) {
        records.push({ name, type, ttl, target: readName(packet, data).name });
      } else if (type === TYPE_SRV) {
        const port = packet.readUInt16BE(data + 4);
        records.push({ name, type, ttl, port, target: readName(packet, data + 6).name });
      } else if (type === TYPE_A && length === 4) {
        records.push({ name, type, ttl, ip: Array.from(packet.subarray(data, offset)).join(".") });
      } else if (type === TYPE_TXT) {
        const txt = {};
        for (let at = data; at < offset; ) {
          const size = packet.readUInt8(at);
          if (at + 1 + size > offset) {
            throw new RangeError("broken text");
          }
          const entry = packet.toString("utf8", at + 1, at + 1 + size);
          const cut = entry.indexOf("=");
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
class Findings {
  instances = /* @__PURE__ */ new Set();
  services = /* @__PURE__ */ new Map();
  texts = /* @__PURE__ */ new Map();
  /** host -> address; own: the host itself said so, which beats the cache of another host */
  hosts = /* @__PURE__ */ new Map();
  add(packet, sender) {
    for (const record of parseAnswer(packet)) {
      if (record.ttl === 0) {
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
  result() {
    const found = /* @__PURE__ */ new Map();
    for (const instance of this.instances) {
      const service = this.services.get(instance);
      const ip = service && this.hosts.get(service.host)?.ip;
      const txt = this.texts.get(instance) ?? {};
      const serialNumber = (txt.serialnumber || (txt.mac ?? "").replace(/[^0-9a-f]/gi, "")).toUpperCase();
      if (service && ip && serialNumber && !found.has(serialNumber)) {
        found.set(serialNumber, { serialNumber, ip, port: service.port });
      }
    }
    return [...found.values()];
  }
}
function closeQuietly(socket) {
  try {
    socket.close();
  } catch {
  }
}
function bind(socket, port, group) {
  return new Promise((resolve) => {
    socket.on("error", () => resolve(false));
    socket.on("listening", () => {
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
async function discoverFp2(waitMs, deps) {
  const create = deps.socket ?? (() => (0, import_node_dgram.createSocket)({ type: "udp4", reuseAddr: true }));
  let socket;
  try {
    socket = create();
    if (!await bind(socket, MDNS_PORT, MDNS_GROUP)) {
      closeQuietly(socket);
      socket = void 0;
      socket = create();
      if (!await bind(socket, 0)) {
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
    socket.on("message", (message, sender) => {
      findings.add(message, sender?.address ?? "");
    });
    const query = buildQuery();
    const ask = () => {
      try {
        socket.send(query, MDNS_PORT, MDNS_GROUP);
      } catch {
      }
    };
    const first = Math.floor(waitMs / 3);
    ask();
    await deps.delay(first);
    ask();
    await deps.delay(waitMs - first);
  } catch {
  } finally {
    closeQuietly(socket);
  }
  return findings.result();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  AQARA_LIFE_CA,
  FP2_STATUS_ALREADY_COUPLED,
  FP2_STATUS_BAD_TOKEN,
  Fp2Client,
  Fp2Error,
  buildQuery,
  discoverFp2,
  fp2Did,
  parseAnswer,
  sseParser
});
//# sourceMappingURL=fp2-local.js.map
