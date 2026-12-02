import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CERTIFICATE_FORMATS, CERTIFICATE_TEMPLATES, DEFAULT_CERTIFICATE_LAYOUT, certificateCanvas, certificateInitials,
  certificatePaper, layoutFor, normalizeLayout, parseLayoutStore, rememberLayout,
} from '../src/app/certificate-layout.ts';
import { certificateOrnament, certificateSeal } from '../src/app/certificate-ornaments.ts';
import { translate } from '../src/app/i18n.ts';

const get = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the certificate offers several templates, each drawn and translated', () => {
  assert.ok(CERTIFICATE_TEMPLATES.length >= 8);
  const themes = get('src/app/certificate-themes.css') + get('src/app/certificate-vintage.css');
  for (const template of CERTIFICATE_TEMPLATES) {
    if (template.id !== 'classico') assert.ok(themes.includes(`.cs-page.cs-t-${template.id}{`), template.id);
    for (const language of ['en', 'es', 'fr', 'de']) {
      assert.notEqual(translate(template.description, language), template.description, `${language}: ${template.id}`);
    }
  }
  assert.equal(translate('Galleria bianca', 'en'), 'White gallery');
  assert.equal(translate('Formato della carta', 'de'), 'Papierformat');
});

test('the classic certificate on upright A4 stays the default and is drawn without scaling', () => {
  assert.deepEqual(DEFAULT_CERTIFICATE_LAYOUT, { template: 'classico', format: 'a4', orientation: 'portrait' });
  const paper = certificatePaper(DEFAULT_CERTIFICATE_LAYOUT);
  assert.deepEqual(paper, { width: 210, height: 297, shape: 'portrait', scale: 1 });
  assert.deepEqual(certificateCanvas(paper), { width: 210, height: 296, scale: 1 });
});

test('every paper size and orientation maps its canvas exactly onto the sheet', () => {
  for (const format of CERTIFICATE_FORMATS) {
    for (const orientation of ['portrait', 'landscape']) {
      const paper = certificatePaper({ template: 'notte', format: format.id, orientation });
      const square = format.width === format.height;
      assert.equal(paper.shape, square ? 'square' : orientation);
      assert.equal(paper.width, !square && orientation === 'landscape' ? format.height : format.width);
      assert.ok(paper.scale >= 0.6 && paper.scale <= 1.5, `${format.id}: ${paper.scale}`);
      for (const fit of [1, 0.7]) {
        const canvas = certificateCanvas(paper, fit);
        assert.ok(Math.abs(canvas.width * canvas.scale - paper.width) < 1e-9);
        assert.ok(Math.abs(canvas.height * canvas.scale - (paper.height - 1)) < 1e-9, 'a millimetre stays free for the printer');
      }
    }
  }
});

test('damaged or unknown preferences fall back to a printable layout', () => {
  assert.deepEqual(normalizeLayout(null), DEFAULT_CERTIFICATE_LAYOUT);
  assert.deepEqual(normalizeLayout({ template: 'x', format: 'y', orientation: 'z' }), DEFAULT_CERTIFICATE_LAYOUT);
  assert.equal(normalizeLayout({ format: 'q21', orientation: 'landscape' }).orientation, 'portrait', 'a square has no orientation');
  for (const raw of [null, '', '{', '12', '"a"', '{"byId":5}']) {
    assert.deepEqual(parseLayoutStore(raw), { last: DEFAULT_CERTIFICATE_LAYOUT, byId: {} }, String(raw));
  }
});

test('each certificate keeps its own layout and a new one starts from the last choice', () => {
  const night = { template: 'notte', format: 'a5', orientation: 'landscape' };
  const deco = { template: 'deco', format: 'a3', orientation: 'portrait' };
  let store = rememberLayout(parseLayoutStore(null), 'one', night);
  store = rememberLayout(store, 'two', deco);
  const reloaded = parseLayoutStore(JSON.stringify(store));
  assert.deepEqual(layoutFor(reloaded, 'one'), night);
  assert.deepEqual(layoutFor(reloaded, 'two'), deco);
  assert.deepEqual(layoutFor(reloaded, 'new'), deco);
  assert.deepEqual(layoutFor(reloaded, 'constructor'), deco, 'object prototype keys are not stored layouts');
});

test('the seal carries the initials of the artist', () => {
  assert.equal(certificateInitials('Maria Rossi'), 'MR');
  assert.equal(certificateInitials('  maria teresa bianchi '), 'MB');
  assert.equal(certificateInitials('Banksy'), 'B');
  assert.equal(certificateInitials(''), '');
});

test('the printed sheet declares the chosen paper and can be measured before printing', () => {
  const sheet = get('src/app/certificate-sheet.component.ts');
  assert.match(sheet, /@page\{size:\$\{this\.paper\.width\}mm \$\{this\.paper\.height\}mm;margin:0\}/);
  assert.match(sheet, /scrollHeight <= region\.clientHeight/, 'long texts are fitted, not cut off');
  const html = get('src/app/app.component.html');
  assert.match(html, /\[layout\]="certificateLayout" \[forPrint\]="true"/);
  assert.match(html, /<rp-certificate-designer/);
  assert.doesNotMatch(get('src/app/app.component.css'), /\.print-only\{display:none\}/);
});

test('the vintage templates are drawn in vectors, for the exact size of the paper', () => {
  const drawn = ['pergamena', 'filigrana', 'velluto', 'liberty'];
  assert.deepEqual(CERTIFICATE_TEMPLATES.slice(0, 4).map(template => template.id), drawn, 'the precious ones come first');
  for (const id of drawn) {
    for (const [width, height] of [[210, 296], [297, 209], [240, 238.8], [164, 232]]) {
      const art = certificateOrnament(id, width, height, 'one');
      assert.ok(art.startsWith('<svg') && art.endsWith('</svg>'), id);
      assert.ok(art.includes(`viewBox="0 0 ${width} ${height}"`), id);
      assert.doesNotMatch(art, /NaN|Infinity|undefined|<script|<image|href=/, id);
      assert.ok(art.length < 400_000, `${id}: ${art.length}`);
    }
    assert.equal(certificateOrnament(id, 210, 296, 'one'), certificateOrnament(id, 210, 296, 'one'), 'the same sheet every time');
    const seal = certificateSeal(id, 'two');
    assert.ok(seal.startsWith('<svg'), id);
    assert.doesNotMatch(seal, /NaN|undefined/, id);
    for (const reference of (certificateOrnament(id, 210, 296, 'one') + seal).matchAll(/url(#([w-]+))/g)) {
      assert.ok((certificateOrnament(id, 210, 296, 'one') + seal).includes(`id="${reference[1]}"`), `${id}: missing ${reference[1]}`);
    }
  }
  for (const template of CERTIFICATE_TEMPLATES.filter(item => !drawn.includes(item.id))) {
    assert.equal(certificateOrnament(template.id, 210, 296, 'one'), '');
    assert.equal(certificateSeal(template.id, 'one'), '');
  }
});
