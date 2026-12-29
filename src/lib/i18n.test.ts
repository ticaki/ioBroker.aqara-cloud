import { expect } from 'chai';
import { readFileSync } from 'node:fs';

const read = (file: string): any => JSON.parse(readFileSync(file, 'utf8'));

const languages = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/** Attributes of jsonConfig whose string value is a key of the translations */
const textAttributes = ['label', 'help', 'text', 'tooltip', 'title'];

/**
 * Collects all translation keys used anywhere in the given part of jsonConfig
 *
 * @param node part of jsonConfig
 * @param keys keys found so far
 */
function collectKeys(node: unknown, keys = new Set<string>()): Set<string> {
    if (!node || typeof node !== 'object') {
        return keys;
    }
    for (const [name, value] of Object.entries(node)) {
        if (typeof value === 'string' && textAttributes.includes(name)) {
            keys.add(value);
        } else if ((name === 'result' || name === 'error') && typeof value === 'object' && value) {
            Object.values(value as Record<string, string>).forEach(key => keys.add(key));
        } else if (name === 'confirm' && typeof value === 'object' && value) {
            const { title, text, ok, cancel } = value as Record<string, string | undefined>;
            [title, text, ok, cancel].forEach(key => key && keys.add(key));
        } else {
            collectKeys(value, keys);
        }
    }
    return keys;
}

const placeholders = (text: string): number => text.split('%s').length - 1;

describe('texts of the settings', () => {
    const used = [...collectKeys(read('admin/jsonConfig.json').items)];
    const english: Record<string, string> = read('admin/i18n/en.json');

    for (const language of languages) {
        const texts: Record<string, string> = read(`admin/i18n/${language}.json`);

        it(`has a text in ${language} for every key of jsonConfig`, () => {
            expect(used).to.not.be.empty;
            expect(used.filter(key => !texts[key])).to.be.empty;
        });

        it(`has the same keys and placeholders in ${language} as in en`, () => {
            expect(Object.keys(texts).sort()).to.deep.equal(Object.keys(english).sort());
            for (const [key, text] of Object.entries(texts)) {
                expect(placeholders(text), key).to.equal(placeholders(english[key]));
            }
        });
    }

    it('has all translations of io-package.json', () => {
        const { common } = read('io-package.json');
        for (const texts of [common.titleLang, common.desc, ...Object.values(common.news)]) {
            expect(Object.keys(texts as object)).to.have.members(languages);
        }
    });
});
