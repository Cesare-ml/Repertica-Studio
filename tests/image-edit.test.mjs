import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOperations, clampPan, cropChanged, cropForRatio, defaultCrop, defaultSharpening, emptyEditState,
  moveCropCorner, perspectiveChanged, perspectiveRatio, readAdjustments, readSnapshot, snapshotFromOperations, zoomAt,
} from '../src/app/image-edit.ts';

test('an untouched editor has nothing to apply', () => {
  const result = buildOperations(emptyEditState());
  assert.equal(result.ok, false);
  assert.match(result.error, /Nessuna modifica/);
});

test('crop, rotation, mirroring and adjustments become native operations in the right order', () => {
  const state = emptyEditState();
  state.crop = { x: 0.2, y: 0.1, width: 0.5, height: 0.6 };
  state.rotation = 90;
  state.flipHorizontal = true;
  state.grade.exposure = 150; state.grade.contrast = -20; state.grade.saturation = 10;
  const result = buildOperations(state);
  assert.equal(result.ok, true);
  assert.deepEqual(result.operations.map(o => o.type), ['crop', 'rotate', 'flip', 'color_grade']);
  assert.deepEqual(result.operations[0], { type: 'crop', x: 0.2, y: 0.1, width: 0.5, height: 0.6 });
  assert.deepEqual(result.operations[3].settings, {
    exposure: 1.5, contrast: -0.2, saturation: 0.1, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    tint: 0, temperature: 0, vibrance: 0, mixer: [],
  });
});

test('a perspective correction replaces the crop, as in the Gestionale', () => {
  const state = emptyEditState();
  state.crop = { x: 0.3, y: 0.3, width: 0.3, height: 0.3 };
  state.perspective = [{ x: 0.05, y: 0.12 }, { x: 0.93, y: 0.08 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.95 }];
  const result = buildOperations(state);
  assert.deepEqual(result.operations.map(o => o.type), ['perspective']);
  assert.equal(result.operations[0].outputAspectRatio, null);
  state.perspectiveMode = '3:2';
  assert.equal(buildOperations(state).operations[0].outputAspectRatio, 1.5);
});

test('a fixed output ratio alone already requests the perspective step, custom measures must be complete', () => {
  const state = emptyEditState();
  state.perspectiveMode = '16:9';
  assert.deepEqual(buildOperations(state).operations.map(o => o.type), ['perspective']);
  state.perspectiveMode = 'custom';
  assert.equal(buildOperations(state).ok, false);
  state.customWidth = 60; state.customHeight = 40;
  assert.equal(perspectiveRatio(state), 1.5);
  assert.equal(buildOperations(state).ok, true);
});

test('artwork proportions are the default for perspective and do not alter an unrelated edit', () => {
  const state = emptyEditState({ width_cm: 40, height_cm: 60 });
  assert.equal(state.perspectiveMode, 'artwork');
  assert.equal(buildOperations(state).ok, false);
  assert.equal(buildOperations(state, 'perspective').operations[0].outputAspectRatio, 2 / 3);
  state.grade.shadows = 40;
  assert.deepEqual(buildOperations(state, 'adjust').operations.map(operation => operation.type), ['color_grade']);
  state.crop = { x: 0, y: 0, width: 0.5, height: 0.6 };
  assert.equal(buildOperations(state, 'crop').operations[0].type, 'crop');
  state.perspective[0] = { x: 0.13, y: 0.11 };
  assert.equal(buildOperations(state, 'adjust').operations[0].outputAspectRatio, 2 / 3);
  assert.equal(emptyEditState({ width_cm: 100, height_cm: 1 }).perspectiveMode, 'auto');
  assert.equal(emptyEditState({ width_cm: 40, height_cm: null }).perspectiveMode, 'auto');
});

test('crop presets fit the largest centred box inside the picture', () => {
  const wide = cropForRatio(1, 200, 100);   // square inside a 2:1 picture
  assert.deepEqual([wide.x, wide.y, wide.width, wide.height], [0.25, 0, 0.5, 1]);
  const tall = cropForRatio(16 / 9, 100, 200);
  assert.ok(Math.abs(tall.width - 1) < 1e-9 && tall.height < 1 && Math.abs(tall.y - (1 - tall.height) / 2) < 1e-9);
  assert.deepEqual(cropForRatio(0, 100, 100), defaultCrop());
});

test('dragging a crop corner keeps a minimum size and stays inside the image', () => {
  const box = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
  assert.deepEqual(moveCropCorner(box, 2, { x: 0.9, y: 0.95 }), { x: 0.2, y: 0.2, width: 0.7, height: 0.75 });
  const crushed = moveCropCorner(box, 0, { x: 5, y: 5 });
  assert.ok(crushed.width >= 0.03 - 1e-9 && crushed.height >= 0.03 - 1e-9 && crushed.x + crushed.width <= 0.7 + 1e-9);
  const outside = moveCropCorner(box, 2, { x: 4, y: -2 });
  assert.ok(outside.x + outside.width <= 1 + 1e-9 && outside.height >= 0.03 - 1e-9);
  assert.equal(cropChanged(box), true);
  assert.equal(cropChanged(defaultCrop()), false);
  assert.equal(perspectiveChanged(emptyEditState().perspective), false);
});

test('the colour mixer sends only adjusted ranges and uses native normalized settings', () => {
  const state = emptyEditState();
  state.grade.highlights = -32;
  state.grade.temperature = 10;
  state.mixer.blue = { hue: 20, saturation: -55, luminance: 40 };
  state.mixer.red = { hue: 0, saturation: 0, luminance: 0 };
  const [grade] = buildOperations(state).operations;
  assert.equal(grade.type, 'color_grade');
  assert.equal(grade.settings.highlights, -0.32);
  assert.equal(grade.settings.temperature, 0.1);
  assert.equal(grade.settings.mixer_version, 2);
  assert.deepEqual(grade.settings.mixer, [{ band: 'blue', hue: 0.2, saturation: -0.55, luminance: 0.4 }]);
});

test('individual groups can be disabled without losing their values or affecting other groups', () => {
  const state = emptyEditState();
  state.crop = { x: 0.1, y: 0.1, width: 0.6, height: 0.7 };
  state.lensDistortion = 20;
  state.rotation = 90;
  state.flipHorizontal = true;
  state.legacyAdjust = { exposure: 5, contrast: 0, saturation: 0 };
  state.grade.exposure = 40;
  state.grade.temperature = 20;
  state.mixer.red = { hue: 0, saturation: 40, luminance: 0 };
  state.effects.texture = 30;
  state.sharpening.amount = 50;
  const ops = () => buildOperations(state).operations;
  assert.deepEqual(ops().map(op => op.type), ['lens_correction', 'crop', 'rotate', 'flip', 'adjust', 'color_grade', 'photo_effects', 'sharpen']);
  state.enabledGroups.tone = false;
  assert.equal(ops().find(op => op.type === 'color_grade').settings.exposure, 0);
  assert.equal(ops().find(op => op.type === 'color_grade').settings.temperature, 0.2);
  state.enabledGroups.color = false;
  assert.equal(ops().find(op => op.type === 'color_grade').settings.temperature, 0);
  state.enabledGroups.mixer = false;
  assert.ok(!ops().some(op => op.type === 'color_grade'));
  for (const [group, excluded] of [['lens', 'lens_correction'], ['effects', 'photo_effects'], ['sharpening', 'sharpen'], ['legacy', 'adjust'], ['orientation', 'rotate']]) {
    state.enabledGroups[group] = false;
    assert.ok(!ops().some(op => op.type === excluded));
  }
  assert.deepEqual(ops().map(op => op.type), ['crop']);
  const reopened = readSnapshot(JSON.parse(JSON.stringify({ state, tool: 'adjust' })));
  assert.deepEqual(reopened.state.enabledGroups, state.enabledGroups);
  assert.equal(reopened.state.grade.exposure, 40);
  assert.equal(reopened.state.grade.temperature, 20);
  assert.equal(reopened.state.mixer.red.saturation, 40);
  assert.equal(reopened.state.effects.texture, 30);
  assert.equal(reopened.state.rotation, 90);
  for (const group of Object.keys(state.enabledGroups)) reopened.state.enabledGroups[group] = true;
  assert.equal(buildOperations(reopened.state).operations.find(op => op.type === 'color_grade').settings.exposure, 0.4);
  assert.ok(Object.values(readAdjustments({ grade: state.grade }).enabledGroups).every(Boolean));
});

test('existing mixer recipes retain their original rendering until the mixer is changed', () => {
  const previous = emptyEditState();
  previous.mixer.red = { hue: 0, saturation: 60, luminance: 10 };
  delete previous.mixerVersion;
  const snapshot = readSnapshot({ state: previous, tool: 'adjust' });
  assert.equal(snapshot.state.mixerVersion, 1);
  let operations = buildOperations(snapshot.state, snapshot.tool).operations;
  assert.equal(operations[0].settings.mixer_version, undefined);
  snapshot.state.grade.contrast = 12;
  operations = buildOperations(snapshot.state, snapshot.tool).operations;
  assert.equal(operations[0].settings.mixer_version, undefined);
  assert.equal(snapshotFromOperations(operations).state.mixerVersion, 1);
  snapshot.state.mixerVersion = 2;
  operations = buildOperations(snapshot.state, snapshot.tool).operations;
  assert.equal(operations[0].settings.mixer_version, 2);
  assert.equal(snapshotFromOperations(operations).state.mixerVersion, 2);
});

test('lens correction runs before crop and perspective, while sharpening follows colour grading', () => {
  const state = emptyEditState({ width_cm: 40, height_cm: 60 });
  state.lensDistortion = -41;
  state.crop = { x: 0.1, y: 0.18, width: 0.55, height: 0.68 };
  state.grade.contrast = 15;
  state.sharpening = { amount: 125, radius: 1.4, detail: 55, masking: 70 };
  const { operations } = buildOperations(state, 'crop');
  assert.deepEqual(operations.map(operation => operation.type), ['lens_correction', 'crop', 'color_grade', 'sharpen']);
  assert.deepEqual(operations[0], { type: 'lens_correction', distortion: -0.41 });
  assert.deepEqual(operations.at(-1), { type: 'sharpen', settings: { amount: 1.25, radius: 1.4, detail: 0.55, masking: 0.7 } });

  const perspective = buildOperations(state, 'perspective').operations;
  assert.equal(perspective[1].type, 'perspective');
  assert.equal(perspective[1].outputAspectRatio, 2 / 3);
  state.sharpening = { ...defaultSharpening(), radius: 2, masking: 65 };
  assert.equal(buildOperations(state, 'crop').operations.some(operation => operation.type === 'sharpen'), false);
});

test('zoom pins the point under the pointer and panning keeps image edges reachable', () => {
  assert.deepEqual(zoomAt({ x: 0, y: 0 }, { x: 50, y: -30 }, 1, 2), { x: -50, y: 30 });
  const image = { width: 400, height: 250 };
  const viewport = { width: 450, height: 300 };
  assert.deepEqual(clampPan({ x: -999, y: 999 }, image, viewport, 2), { x: -175, y: 100 });
  const fitted = clampPan({ x: 25, y: -55 }, image, viewport, 1);
  assert.equal(Math.abs(fitted.x) + Math.abs(fitted.y), 0);
});

test('a saved perspective and effect settings survive reopening and changing the active tool', () => {
  const state = emptyEditState({ width_cm: 40, height_cm: 60 });
  state.geometryTool = 'perspective';
  state.effects = { texture: 40, clarity: -20, dehaze: 35, noise: 25, moire: 30 };
  state.sharpening.radius = 1.7;
  const restored = readSnapshot(JSON.parse(JSON.stringify({ state, tool: 'adjust' })), { width_cm: 40, height_cm: 60 });
  const result = buildOperations(restored.state, 'adjust');
  assert.deepEqual(result.operations.map(op => op.type), ['perspective', 'photo_effects']);
  assert.deepEqual(result.operations[1].settings, { texture: 0.4, clarity: -0.2, dehaze: 0.35, noise: 0.25, moire: 0.3 });
  assert.equal(restored.state.sharpening.radius, 1.7);
  const legacy = snapshotFromOperations(result.operations, { width_cm: 40, height_cm: 60 });
  assert.deepEqual(buildOperations(legacy.state, legacy.tool).operations, result.operations);
});

test('older light adjustments reopen using the original processing operation', () => {
  const previous = [{ type: 'adjust', exposure: 0.3, contrast: -0.4, saturation: 0.2 }];
  const snapshot = snapshotFromOperations(previous);
  assert.deepEqual(snapshot.state.legacyAdjust, { exposure: 30, contrast: -40, saturation: 20 });
  assert.deepEqual(buildOperations(snapshot.state, snapshot.tool).operations, previous);
});
