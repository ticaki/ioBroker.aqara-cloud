/*
 * Maps the resources of the Aqara cloud to ioBroker states. Pure functions only.
 */
import { createHash } from 'node:crypto';

import type { AqaraResourceInfo } from './aqara-api';

/** How the values of a resource are converted. */
export type ResourceKind = 'boolean' | 'number' | 'string';

export interface ResourceMapping {
    common: ioBroker.StateCommon;
    kind: ResourceKind;
    /** true in the state means 0 in the cloud */
    invert?: boolean;
}

/*
 * `access` of query.resource.info (Aqara documentation, ResourceManagement): 1 readable, 2 reportable,
 * 4 writable, combined by addition. Only the writable bit matters here.
 */
const ACCESS_WRITE = 4;

const MAX_DESCRIPTION = 200;

interface KnownResource {
    /** the meaning of an id can depend on the model, then the English name of the resource has to match */
    name?: RegExp;
    kind: ResourceKind;
    role: string;
    /** role if the resource is writable; without it the resource is always read-only */
    writeRole?: string;
    unit?: string;
    invert?: boolean;
}

/*
 * Only well-founded ids. "AqaraBridge" is niceboygithub/AqaraBridge, core/aiot_mapping.py. Where the scale of the raw
 * value is not documented (temperature, humidity, pressure, voltage), the value stays raw and gets the neutral role
 * "value": a specific role would make a visualization show 2350 as degrees.
 */
const KNOWN_RESOURCES: Record<string, KnownResource[]> = {
    // battery level in percent (AqaraBridge "battery")
    '8.0.2001': [{ kind: 'number', role: 'value.battery', unit: '%' }],
    // battery voltage (AqaraBridge "voltage")
    '8.0.2008': [{ kind: 'number', role: 'value' }],
    // "WiFi signal strength", -100 to 0 (query.resource.info), claims to be writable
    '8.0.2026': [{ kind: 'number', role: 'value.rssi', unit: 'dBm' }],
    // "The device is offline", 0 offline, 1 online (query.resource.info), claims to be writable
    // The name says offline while 1 means online, so the value is inverted to fit the name. The role stays general:
    // the adapter has a state unreach of its own for every device, and a detailed role may be used once per device.
    '8.0.2045': [{ kind: 'boolean', role: 'indicator', invert: true }],
    // AqaraBridge "temperature" and "humidity"; other models use 0.1.85 for smoke or gas
    '0.1.85': [{ name: /temperature/i, kind: 'number', role: 'value' }],
    '0.2.85': [{ name: /humidity/i, kind: 'number', role: 'value' }],
    // AqaraBridge "pressure" or "illumination", depending on the model
    '0.3.85': [
        { name: /pressure/i, kind: 'number', role: 'value' },
        { name: /illumina|lux/i, kind: 'number', role: 'value.brightness', unit: 'lux' },
    ],
    // "Illuminance" of the presence sensor FP2 (query.resource.info)
    '0.4.85': [{ name: /illumina|lux/i, kind: 'number', role: 'value.brightness', unit: 'lux' }],
    // AqaraBridge "toggle" of plugs and switches
    '4.1.85': [{ name: /switch|plug|channel/i, kind: 'boolean', role: 'sensor.switch', writeRole: 'switch' }],
};

/**
 * Turns a text of the cloud, for example the id of a device, into a part of an object id. Dots become '_'. If that
 * could make two texts equal, a hash of the original is appended.
 *
 * @param raw the text from the cloud
 */
export function safeId(raw: string): string {
    const id = raw.replace(/[^A-Za-z0-9_-]/g, '_');
    if (/^[A-Za-z0-9.-]+$/.test(raw)) {
        return id;
    }
    return `${id}-${createHash('sha1').update(raw).digest('hex').slice(0, 8)}`;
}

/**
 * The parts of object ids for a list of ids of the cloud. Ids of ioBroker must be unique without regard to upper and
 * lower case; two ids of the cloud that differ only there both get a hash of the original appended.
 *
 * @param raws the ids from the cloud
 */
export function safeIds(raws: string[]): Map<string, string> {
    const count = new Map<string, number>();
    for (const raw of new Set(raws)) {
        const key = safeId(raw).toLowerCase();
        count.set(key, (count.get(key) ?? 0) + 1);
    }
    const ids = new Map<string, string>();
    for (const raw of raws) {
        const id = safeId(raw);
        const clash = (count.get(id.toLowerCase()) ?? 0) > 1;
        ids.set(raw, clash ? `${id}-${createHash('sha1').update(raw).digest('hex').slice(0, 8)}` : id);
    }
    return ids;
}

/**
 * The id of the state of a resource.
 *
 * @param resourceId id of the resource, for example 3.51.85
 */
export function resourceStateId(resourceId: string): string {
    return resourceId.replace(/[^A-Za-z0-9_-]/g, '_');
}

function toNumber(value: unknown): number | undefined {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value !== 'string' || !value.trim()) {
        return undefined;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
}

/**
 * The enums of a resource as value -> name, if all values are numbers.
 *
 * @param text JSON text of an object name -> value
 */
function parseEnums(text: string | null | undefined): Record<string, string> | undefined {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text || 'null');
    } catch {
        return undefined;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
    }
    const states: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
        const number = toNumber(value);
        if (number === undefined) {
            return undefined;
        }
        states[String(number)] = name;
    }
    return Object.keys(states).length ? states : undefined;
}

function isJson(text: string): boolean {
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

function fromSample(sample: string | undefined): { kind: ResourceKind; role: string } {
    if (sample === undefined) {
        return { kind: 'string', role: 'state' };
    }
    // leading zeros and very long numbers stay texts, a number would change them
    if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(sample) && Math.abs(Number(sample)) <= Number.MAX_SAFE_INTEGER) {
        return { kind: 'number', role: 'value' };
    }
    return { kind: 'string', role: isJson(sample) ? 'json' : 'text' };
}

/**
 * Role of a read-only boolean, guessed from the name and the enum names of the resource.
 *
 * @param text name and enum names
 */
function sensorRole(text: string): string {
    if (/presence|no ?one|someone|occupan|existence/i.test(text)) {
        return 'sensor.presence';
    }
    return /motion|movement/i.test(text) ? 'sensor.motion' : 'sensor';
}

/**
 * Tells whether a writable resource configures the device instead of operating it. Such states get ".setting" as the
 * second level of their role (stateroles.md, "Configuration/Setting States"). The cloud does not say it, so this goes
 * by the id (14.x and 8.0.x hold settings on all models seen so far) and by the name.
 *
 * @param resourceId id of the resource
 * @param name name of the resource
 */
function isSetting(resourceId: string, name: string): boolean {
    return (
        /^(14|8\.0)\./.test(resourceId) ||
        /setting|sensitivity|do not disturb|indicator|installation|delay|(function|reporting|statistics) switch/i.test(
            name,
        )
    );
}

/**
 * Describes the state of a resource.
 *
 * @param resourceId id of the resource
 * @param info description of the resource, missing for some resources
 * @param sample a current value, used if the description does not tell the type
 */
export function mapResource(resourceId: string, info: AqaraResourceInfo | undefined, sample?: string): ResourceMapping {
    const name = info?.name?.trim() || resourceId;
    const writable = ((info?.access ?? 0) & ACCESS_WRITE) !== 0;
    const common: ioBroker.StateCommon = { name, type: 'string', role: 'state', read: true, write: writable };

    const description = info?.description?.replace(/\s+/g, ' ').trim();
    if (description && description !== name) {
        common.desc =
            description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION - 1)}…` : description;
    }
    // a numeric unit is a code of the cloud without a published table
    const unit = typeof info?.unit === 'string' ? info.unit.trim() : '';
    if (unit && unit.length <= 10 && toNumber(unit) === undefined) {
        common.unit = unit;
    }

    const states = parseEnums(info?.enums);
    const min = toNumber(info?.minValue);
    const max = toNumber(info?.maxValue);
    const known = KNOWN_RESOURCES[resourceId]?.find(entry => !entry.name || entry.name.test(info?.name ?? ''));
    const setting = isSetting(resourceId, name) ? '.setting' : '';
    let kind: ResourceKind;

    if (known) {
        kind = known.kind;
        common.write = writable && !!known.writeRole;
        common.role = common.write ? known.writeRole! : known.role;
        if (known.unit) {
            common.unit = known.unit;
        }
    } else if (writable && states && Object.keys(states).join() === '1') {
        // one value only, like "Execute": writing it triggers something, there is nothing to read
        kind = 'boolean';
        common.role = 'button';
        common.read = false;
    } else if (states && Object.keys(states).sort().join() === '0,1') {
        kind = 'boolean';
        common.role = writable ? `switch${setting}` : sensorRole(`${name} ${Object.values(states).join(' ')}`);
    } else if (states || min !== undefined || max !== undefined) {
        kind = 'number';
        common.role = writable ? `level${setting}` : 'value';
        if (states) {
            common.states = states;
        }
    } else {
        const guess = fromSample(sample);
        kind = guess.kind;
        common.role = writable && kind === 'number' ? `level${setting}` : guess.role;
    }

    common.type = kind;
    // the limits of an enum are its states
    if (kind === 'number' && !common.states && !(min !== undefined && max !== undefined && min >= max)) {
        if (min !== undefined) {
            common.min = min;
        }
        if (max !== undefined) {
            common.max = max;
        }
    }
    return known?.invert ? { common, kind, invert: true } : { common, kind };
}

/**
 * Converts a value of the cloud to the value of the state.
 *
 * @param mapping the mapping of the resource
 * @param raw the value as text
 */
export function toStateValue(mapping: ResourceMapping, raw: string): ioBroker.StateValue {
    switch (mapping.kind) {
        case 'boolean':
            if (raw !== '0' && raw !== '1') {
                return null;
            }
            return (raw === '1') !== !!mapping.invert;
        case 'number':
            return toNumber(raw) ?? null;
        default:
            return raw;
    }
}

/**
 * Converts the value of a state to the text the cloud expects. Returns undefined for a value that does not fit.
 *
 * @param mapping the mapping of the resource
 * @param value the value of the state
 */
export function toCloudValue(mapping: ResourceMapping, value: ioBroker.StateValue): string | undefined {
    const { kind, common } = mapping;
    if (kind === 'boolean') {
        if (typeof value !== 'boolean') {
            return undefined;
        }
        return value !== !!mapping.invert ? '1' : '0';
    }
    if (kind === 'string') {
        return typeof value === 'string' ? value : undefined;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return undefined;
    }
    if ((common.min !== undefined && value < common.min) || (common.max !== undefined && value > common.max)) {
        return undefined;
    }
    const text = String(value);
    return typeof common.states === 'object' && !Object.hasOwn(common.states, text) ? undefined : text;
}
