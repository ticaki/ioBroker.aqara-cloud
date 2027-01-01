import { expect } from 'chai';

import type { AqaraResourceInfo } from './aqara-api';
import {
    deviceName,
    mapResource,
    resourceName,
    resourceStateId,
    safeId,
    safeIds,
    toCloudValue,
    toStateValue,
} from './resources';

function info(part: Partial<AqaraResourceInfo> = {}): AqaraResourceInfo {
    return {
        resourceId: '0.99.85',
        name: 'Some resource',
        description: '',
        access: 3,
        enums: null,
        minValue: null,
        maxValue: null,
        unit: null,
        defaultValue: null,
        model: 'lumi.test.v1',
        ...part,
    };
}

const PRESENCE = '{"No one":"0","Someone":"1"}';
const ON_OFF = '{"Turn off":"0","Turn on":"1"}';
const SENSITIVITY = '{"Low":"1","High":"3","Medium":"2"}';

describe('resources: ids', () => {
    it('keeps ids apart that differ only in upper and lower case', () => {
        const ids = safeIds(['AL.1', 'al.1', 'AL.2']);
        expect(ids.get('AL.2')).to.equal('AL_2');
        expect(ids.get('AL.1')).to.match(/^AL_1-[0-9a-f]{8}$/);
        expect(ids.get('al.1')).to.match(/^al_1-[0-9a-f]{8}$/);
        expect(ids.get('AL.1')!.toLowerCase()).to.not.equal(ids.get('al.1')!.toLowerCase());
        expect(safeIds(['AL.1', 'AL.1']).get('AL.1')).to.equal('AL_1');
    });

    it('replaces dots of device ids', () => {
        expect(safeId('lumi1.54ef44aabbcc')).to.equal('lumi1_54ef44aabbcc');
        expect(safeId('AL.123456')).to.equal('AL_123456');
    });

    it('keeps ids unique and clean', () => {
        const ids = ['a.b', 'a_b', 'a b', 'a/b', 'a*b', 'ü', 'ö', ''].map(safeId);
        expect(new Set(ids).size).to.equal(ids.length);
        for (const id of ids) {
            expect(id).to.match(/^[A-Za-z0-9_-]+$/);
        }
    });

    it('builds the state id of a resource', () => {
        expect(resourceStateId('3.51.85')).to.equal('3_51_85');
        expect(resourceStateId('8.0.2045')).to.equal('8_0_2045');
    });
});

describe('resources: types and roles', () => {
    it('maps a read-only 0/1 enum of presence to a boolean', () => {
        const m = mapResource('3.51.85', info({ name: 'Human presence status reporting', enums: PRESENCE }));
        expect(m.kind).to.equal('boolean');
        expect(m.common).to.include({ type: 'boolean', role: 'sensor.presence', read: true, write: false });
        expect(m.common.states).to.equal(undefined);
    });

    it('gives a detection area the general role, a detailed one may be used once per device', () => {
        const enums = '{"unmanned":"0","Someone":"1"}';
        expect(mapResource('3.7.85', info({ name: 'Detection area 7', enums })).common.role).to.equal('sensor');
        expect(mapResource('3.1.85', info({ name: 'Detection area 1: No one', enums })).common.role).to.equal('sensor');
    });

    it('uses motion and generic sensor roles', () => {
        const enums = '{"no":0,"yes":1}';
        expect(mapResource('3.1.85', info({ name: 'Motion status', enums })).common.role).to.equal('sensor.motion');
        expect(mapResource('3.9.99', info({ enums })).common.role).to.equal('sensor');
    });

    it('maps a writable 0/1 enum to a switch', () => {
        const m = mapResource('4.22.85', info({ access: 7, enums: ON_OFF }));
        expect(m.common).to.include({ type: 'boolean', role: 'switch', write: true });
    });

    it('takes write access from bit value 4 only', () => {
        for (const access of [0, 1, 2, 3]) {
            expect(mapResource('4.9.85', info({ access, enums: ON_OFF })).common.write).to.equal(false);
        }
        for (const access of [4, 5, 6, 7]) {
            const m = mapResource('4.9.85', info({ access, enums: ON_OFF }));
            expect(m.common).to.include({ write: true, read: true });
        }
    });

    it('maps other numeric enums to numbers with states', () => {
        const read = mapResource('13.9.85', info({ enums: '{"Non-fall":0,"fall":1,"Suspected fall":2}' }));
        expect(read.common).to.include({ type: 'number', role: 'value' });
        expect(read.common.states).to.deep.equal({ 0: 'Non-fall', 1: 'fall', 2: 'Suspected fall' });
        const write = mapResource('14.1.85', info({ access: 7, enums: SENSITIVITY }));
        expect(write.common.role).to.equal('level.setting');
    });

    it('ignores broken or unusable enums', () => {
        for (const enums of ['{broken', '0,1', '[0,1]', 'null', '{}', '{"a":"x","b":"y"}', '{"a":""}', '5']) {
            const m = mapResource('0.99.85', info({ enums }), 'abc');
            expect(m.common).to.include({ type: 'string', role: 'text' });
            expect(m.common.states).to.equal(undefined);
        }
    });

    it('uses min and max, also negative ones', () => {
        const m = mapResource('0.99.85', info({ minValue: -100, maxValue: '0' }));
        expect(m.common).to.include({ type: 'number', role: 'value', min: -100, max: 0 });
        expect(mapResource('1.9.85', info({ access: 7, minValue: 0, maxValue: 150 })).common.role).to.equal('level');
    });

    it('drops implausible limits', () => {
        for (const [minValue, maxValue] of [
            [5, 5],
            [10, 0],
        ]) {
            const m = mapResource('0.99.85', info({ minValue, maxValue }));
            expect(m.kind).to.equal('number');
            expect(m.common).to.not.have.any.keys('min', 'max');
        }
        const oneSided = mapResource('0.99.85', info({ minValue: 0, maxValue: '' }));
        expect(oneSided.common.min).to.equal(0);
        expect(oneSided.common).to.not.have.property('max');
    });

    it('derives the type from the sample', () => {
        const type = (sample: string | undefined): string[] => {
            const m = mapResource('0.99.85', info(), sample);
            return [m.kind, m.common.role];
        };
        expect(type('-56')).to.deep.equal(['number', 'value']);
        expect(type('2.5')).to.deep.equal(['number', 'value']);
        expect(type('[{"x":0,"y":0}]')).to.deep.equal(['string', 'json']);
        expect(type('{"a":1}')).to.deep.equal(['string', 'json']);
        expect(type('[broken')).to.deep.equal(['string', 'text']);
        expect(type('1 - 0 21 * * * - 0 9 * * *')).to.deep.equal(['string', 'text']);
        expect(type('0029')).to.deep.equal(['string', 'text']);
        expect(type('12345678901234567890')).to.deep.equal(['string', 'text']);
        expect(type('')).to.deep.equal(['string', 'text']);
        expect(type(undefined)).to.deep.equal(['string', 'state']);
        expect(mapResource('1.9.85', info({ access: 7 }), '3').common.role).to.equal('level');
    });

    it('works without a description', () => {
        const number = mapResource('0.99.85', undefined, '12');
        expect(number.common).to.deep.equal({
            name: '0.99.85',
            type: 'number',
            role: 'value',
            read: true,
            write: false,
        });
        expect(mapResource('0.99.85', undefined).common).to.include({ type: 'string', role: 'state', write: false });
    });

    it('shortens the description to one line', () => {
        const m = mapResource('0.99.85', info({ description: `first\nsecond ${'x'.repeat(300)}` }));
        expect(m.common.desc).to.have.length(200);
        expect(m.common.desc).to.match(/^first second x+…$/);
        expect(mapResource('0.99.85', info({ description: ' ' })).common).to.not.have.property('desc');
        expect(mapResource('0.99.85', info({ description: null })).common).to.not.have.property('desc');
    });

    it('takes only a textual unit', () => {
        expect(mapResource('0.99.85', info({ unit: 'cm' })).common.unit).to.equal('cm');
        for (const unit of [1, '1', '', null]) {
            expect(mapResource('0.99.85', info({ unit })).common).to.not.have.property('unit');
        }
    });
});

describe('resources: known ids', () => {
    it('keeps measurements read-only although the cloud says writable', () => {
        const wifi = mapResource('8.0.2026', info({ access: 7, minValue: -100, maxValue: 0 }));
        expect(wifi.common).to.include({ role: 'value.rssi', unit: 'dBm', write: false, min: -100, max: 0 });
    });

    it('inverts the online resource, with a general role', () => {
        const enums = '{"Offline":"0","Online":"1"}';
        const m = mapResource('8.0.2045', info({ access: 7, enums }));
        expect(m.common).to.include({ type: 'boolean', role: 'indicator', write: false });
        expect(m.invert).to.equal(true);
        expect(toStateValue(m, '1')).to.equal(false);
        expect(toStateValue(m, '0')).to.equal(true);
        expect(toCloudValue(m, false)).to.equal('1');
        expect(toCloudValue(m, true)).to.equal('0');
    });

    it('knows battery and voltage without a description', () => {
        expect(mapResource('8.0.2001', undefined, '80').common).to.include({ role: 'value.battery', unit: '%' });
        const voltage = mapResource('8.0.2008', undefined, '3015');
        expect(voltage.common).to.include({ role: 'value', type: 'number' });
        expect(voltage.common).to.not.have.property('unit');
    });

    it('checks the name where the id depends on the model', () => {
        const role = (id: string, name: string): string => mapResource(id, info({ name }), '1').common.role;
        expect(role('0.1.85', 'Temperature')).to.equal('value');
        expect(role('0.1.85', 'Smoke density')).to.equal('value');
        expect(role('0.2.85', 'Humidity')).to.equal('value');
        expect(role('0.3.85', 'Atmospheric pressure')).to.equal('value');
        expect(role('0.3.85', 'Illuminance')).to.equal('value.brightness');
        expect(role('0.3.85', 'TVOC')).to.equal('value');
        expect(role('0.4.85', 'Illuminance')).to.equal('value.brightness');
        expect(mapResource('0.1.85', undefined, '2350').common.role).to.equal('value');
    });

    it('does not scale or label temperatures', () => {
        const m = mapResource('0.1.85', info({ name: 'Temperature' }), '2350');
        expect(toStateValue(m, '2350')).to.equal(2350);
        expect(m.common).to.not.have.property('unit');
    });

    it('marks settings with .setting and leaves operating resources alone', () => {
        const map = (id: string, name: string, more: object): ioBroker.StateCommon =>
            mapResource(id, info({ name, access: 7, ...more })).common;
        const onOff = { enums: '{"Close":"0","Open":"1"}' };
        expect(map('4.23.85', 'Do Not Disturb mode switch', onOff).role).to.equal('switch.setting');
        expect(map('4.2.85', 'Channel 2', onOff).role).to.equal('switch');
        expect(map('14.59.85', 'Fall detection delay', { minValue: 0, maxValue: 60 }).role).to.equal('level.setting');
        expect(map('14.1.85', 'Detection', { enums: '{"Low":"1","High":"3"}' }).role).to.equal('level.setting');
        expect(map('1.7.85', 'Brightness', { minValue: 0, maxValue: 100 }).role).to.equal('level');
    });

    it('turns a writable enum with the single value 1 into a button', () => {
        const m = mapResource('4.66.85', info({ name: 'Set to "No Presence"', access: 7, enums: '{"Execute":"1"}' }));
        expect(m.common).to.include({ type: 'boolean', role: 'button', read: false, write: true });
        expect(m.common).to.not.have.property('states');
        expect(toCloudValue(m, true)).to.equal('1');
        const readOnly = mapResource('13.21.703', info({ name: 'Region Update Events', enums: '{"Update":"1"}' }));
        expect(readOnly.common).to.include({ type: 'number', role: 'value', write: false });
    });

    it('maps the plug switch', () => {
        const write = mapResource('4.1.85', info({ name: 'Plug status', access: 7 }));
        expect(write.common).to.include({ type: 'boolean', role: 'switch', write: true });
        const read = mapResource('4.1.85', info({ name: 'Switch status' }));
        expect(read.common).to.include({ role: 'sensor.switch', write: false });
    });
});

describe('resources: values', () => {
    const bool = mapResource('4.9.85', info({ access: 7, enums: ON_OFF }));
    const level = mapResource('1.9.85', info({ access: 7, minValue: -100, maxValue: 0 }));
    const list = mapResource('14.9.85', info({ access: 7, enums: SENSITIVITY }));
    const text = mapResource('8.9.85', info({ access: 7 }), 'abc');

    it('converts back and forth', () => {
        for (const [mapping, raw] of [
            [bool, '0'],
            [bool, '1'],
            [level, '-100'],
            [level, '-2.5'],
            [level, '0'],
            [list, '3'],
            [text, 'x y'],
            [text, ''],
        ] as const) {
            expect(toCloudValue(mapping, toStateValue(mapping, raw))).to.equal(raw);
        }
    });

    it('returns null for values it cannot convert', () => {
        expect(toStateValue(bool, '2')).to.equal(null);
        expect(toStateValue(bool, '')).to.equal(null);
        expect(toStateValue(level, '')).to.equal(null);
        expect(toStateValue(level, ' ')).to.equal(null);
        expect(toStateValue(level, 'abc')).to.equal(null);
        expect(toStateValue(level, 'Infinity')).to.equal(null);
    });

    it('rejects invalid state values', () => {
        for (const value of [null, 1, 'true', '1']) {
            expect(toCloudValue(bool, value)).to.equal(undefined);
        }
        for (const value of [null, true, '-5', Number.NaN, -101, 1]) {
            expect(toCloudValue(level, value)).to.equal(undefined);
        }
        expect(toCloudValue(list, 4)).to.equal(undefined);
        expect(toCloudValue(list, 1.5)).to.equal(undefined);
        expect(toCloudValue(text, 5)).to.equal(undefined);
    });

    it('writes integers without decimals', () => {
        expect(toCloudValue(list, 2.0)).to.equal('2');
        expect(toCloudValue(level, -0)).to.equal('0');
    });
});

describe('resources: names', () => {
    it('keeps the name the user gave a zone', () => {
        expect(resourceName('3.1.85', 'Sofa', '3.1.85')).to.equal('Sofa');
        expect(resourceName('3.1.85', 'Sofa', 'Detection area 1')).to.equal('Sofa');
        expect(resourceName('3.1.85', { en: 'Sofa', de: 'Couch' }, '3.1.85')).to.deep.equal({
            en: 'Sofa',
            de: 'Couch',
        });
    });

    it('takes the name of the description for a new object, an empty name and the bare id', () => {
        expect(resourceName('3.1.85', undefined, 'Detection area 1')).to.equal('Detection area 1');
        expect(resourceName('3.1.85', ' ', 'Detection area 1')).to.equal('Detection area 1');
        expect(resourceName('3.1.85', '3.1.85', 'Detection area 1')).to.equal('Detection area 1');
    });
});

describe('deviceName', () => {
    it('keeps a name the user gave the device', () => {
        expect(deviceName('Wohnzimmer', 'Aqara-FP2', 'Aqara-FP2')).to.equal('Wohnzimmer');
        expect(deviceName('Wohnzimmer', 'Aqara-FP2', 'Living room')).to.equal('Wohnzimmer');
        expect(deviceName({ en: 'Living room', de: 'Wohnzimmer' }, 'Aqara-FP2', 'Aqara-FP2')).to.deep.equal({
            en: 'Living room',
            de: 'Wohnzimmer',
        });
        // written by a version that did not store the name of the cloud
        expect(deviceName('Wohnzimmer', undefined, 'Aqara-FP2')).to.equal('Wohnzimmer');
    });

    it('follows the cloud for a new object, an empty name and a name that is still the one of the cloud', () => {
        expect(deviceName(undefined, undefined, 'Aqara-FP2')).to.equal('Aqara-FP2');
        expect(deviceName(' ', 'Aqara-FP2', 'Aqara-FP2')).to.equal('Aqara-FP2');
        expect(deviceName('Aqara-FP2', 'Aqara-FP2', 'Living room')).to.equal('Living room');
    });
});
