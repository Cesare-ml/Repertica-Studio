import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { APP_LANGUAGES, chooseLanguage, translate } from '../src/app/i18n.ts';

const text = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('OS locale maps BCP-47 and unsupported languages fall back to English',()=>{
  assert.equal(chooseLanguage('it-IT'),'it');
  assert.equal(chooseLanguage('de_DE'),'de');
  assert.equal(chooseLanguage('fr-CA'),'fr');
  assert.equal(chooseLanguage(' ES-MX '),'es');
  assert.equal(chooseLanguage('en-GB'),'en');
  assert.equal(chooseLanguage('zz-ZZ'),'en');
  assert.equal(chooseLanguage(null),'en');
});
test('missing translations fall back to English, not Italian',()=>{
  assert.equal(translate('Opere','it'),'Opere');
  assert.equal(translate('Opere','en'),'Artworks');
  assert.equal(translate('Opere','es'),'Obras');
  assert.equal(translate('Archivio sul tuo computer','de'),'Archive on this computer');
});
test('desktop interface labels with literal translation keys are present in every language', () => {
  const tree = ts.createSourceFile('i18n.ts', text('src/app/i18n.ts'), ts.ScriptTarget.Latest);
  const dictionaries = new Map(tree.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .filter(declaration => ts.isObjectLiteralExpression(declaration.initializer))
    .map(declaration => [declaration.name.text.toLowerCase(), new Set(declaration.initializer.properties.map(property => property.name.text))]));
  const files = readdirSync(new URL('../src/app/', import.meta.url)).filter(file => /(?:\.component\.(?:ts|html)|^studio-download\.component\.ts)$/.test(file));
  for (const language of Object.keys(APP_LANGUAGES).filter(code => code !== 'it')) {
    const keys = dictionaries.get(language);
    for (const file of files) {
      for (const [, value] of text('src/app/' + file).matchAll(/\btr\('((?:\\.|[^'])*)'\)/g)) {
        const key = value.replaceAll("\\'", "'");
        assert.ok(keys.has(key), `${language} · ${file} · ${key}`);
      }
    }
  }
});
