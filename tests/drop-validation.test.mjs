import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { validateDrop } from '../src/app/drop-validation.ts';

test('native drops enforce single selection and case-insensitive image formats', () => {
  assert.equal(validateDrop(['C:\\Users\\a\\photo.JPG'], false, ['jpg', 'png']), null);
  assert.equal(validateDrop(['a.jpg', 'b.png'], false, ['jpg', 'png']), 'Trascina un solo file alla volta.');
  assert.equal(validateDrop(['a.jpg', 'b.pdf'], true, ['jpg', 'png']), 'Formato file non supportato.');
  assert.equal(validateDrop(['a.nef'], false, ['nef', 'cr2']), null);
  assert.equal(validateDrop(['a.pdf', 'b.jpg'], true, null), null);
});
