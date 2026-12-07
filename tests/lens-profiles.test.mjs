import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cameraMounts, lensFitsCamera, lensesForCamera, matchPhotoMetadata, matchesLensSearch, profileAtFocal } from '../src/app/lens-profiles.ts';
import { buildOperations, emptyEditState } from '../src/app/image-edit.ts';

const catalogue = JSON.parse(readFileSync(new URL('../src/assets/lensfun/profiles.json', import.meta.url), 'utf8'));
const camera = catalogue.cameras.find(item => item.label === 'Canon EOS R5');
const lens = catalogue.lenses.find(item => item.label === 'Canon EF 24-70mm f/2.8L II USM');

test('real profiles support adapted mounts, focal interpolation and sensor coverage', () => {
  assert.ok(catalogue.cameras.length > 1000 && catalogue.lenses.length > 1500);
  assert.ok(lensFitsCamera(lens, camera, cameraMounts(camera, catalogue)));
  assert.deepEqual(profileAtFocal(camera, lens, 24).coefficients, [0.02964, -0.07853, 0.02943]);
  const interpolated = profileAtFocal(camera, lens, 26).coefficients;
  assert.ok(interpolated[0] < 0.02964 && interpolated[0] > 0.02151);
  assert.deepEqual(profileAtFocal(camera, lens, 10).coefficients, [0.02964, -0.07853, 0.02943]);
  assert.equal(profileAtFocal({ ...camera, crop: 0.5 }, lens, 24), null);
  assert.equal(profileAtFocal(camera, lens, 0), null);
});

test('all lenses remain discoverable for fixed and unlisted mounts, and search matches words in any order', () => {
  const phone = catalogue.cameras.find(item => item.label.includes('iPhone XS'));
  assert.ok(lensesForCamera(catalogue, phone, true).some(item => item.label === lens.label));
  assert.equal(matchesLensSearch('Canon EOS R5', 'r5 canon'), true);
  assert.equal(matchesLensSearch('Canon EF 24-70mm f/2.8L II USM', 'ii 24 70 ef'), true);
  assert.equal(matchesLensSearch('Canon EOS R5', 'nikon r5'), false);
});

test('Sony Alpha 7 II is visible under its common name and EXIF matches its compatible lens', () => {
  const metadata = { make: 'SONY', model: 'ILCE-7M2', lens_make: 'Sony', lens_model: 'FE 28-70mm F3.5-5.6 OSS', focal_length: 35 };
  const match = matchPhotoMetadata(catalogue, metadata);
  assert.equal(match.camera.label, 'Sony ILCE-7M2');
  assert.match(match.camera.display, /Sony Alpha 7 II/);
  assert.equal(match.lens.label, 'Sony FE 28-70mm f/3.5-5.6 OSS');
  assert.equal(match.focal, 35);
  assert.equal(matchesLensSearch(`${match.camera.label} ${match.camera.display} ${match.camera.search}`, 'sony a7ii'), true);
  assert.equal(matchPhotoMetadata(catalogue, { ...metadata, lens_model: 'unknown lens' }).lens, null);
  assert.equal(matchPhotoMetadata(catalogue, { ...metadata, make: 'Canon' }).camera, null);
  assert.equal(matchPhotoMetadata(catalogue, { ...metadata, focal_length: null }).focal, null);
  const ambiguous = { ...catalogue, lenses: [match.lens, { ...match.lens, label: 'Another compatible calibration' }] };
  assert.equal(matchPhotoMetadata(ambiguous, metadata).lens, null);
});

test('a zoom with several sensor calibrations selects the closest available calibration', () => {
  const fullFrame = catalogue.cameras.find(item => item.label === 'Canon EOS R5');
  const apsc = catalogue.cameras.find(item => item.label === 'Canon EOS R50');
  const choose = body => lensesForCamera(catalogue, body, false)
    .filter(item => item.label === 'Canon EF 24-105mm f/4L IS USM' && item.mounts.includes('Canon EF'));
  assert.equal(choose(fullFrame).length, 1);
  assert.equal(choose(fullFrame)[0].crop, 1);
  assert.equal(choose(apsc).length, 1);
  assert.equal(choose(apsc)[0].crop, 1.611);
});

test('profile and manual correction precede perspective in the saved edit', () => {
  const state = emptyEditState({ width_cm: 40, height_cm: 60 });
  state.lensProfile = profileAtFocal(camera, lens, 24);
  state.lensDistortion = 20;
  const result = buildOperations(state, 'perspective');
  assert.equal(result.ok, true);
  assert.deepEqual(result.operations.map(item => item.type), ['lens_profile', 'lens_correction', 'perspective']);
  assert.equal(result.operations[2].outputAspectRatio, 40 / 60);
});
