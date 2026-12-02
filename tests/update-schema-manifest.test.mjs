import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { schemaManifest, verifySchemaSignature } from '../scripts/update-schema-manifest.mjs';

test('the release workflow signs the same canonical bytes verified by the updater', () => {
  const { publicKey, feed } = JSON.parse(readFileSync(new URL('./fixtures/update-schema-signed.json', import.meta.url), 'utf8'));
  const pubLines = Buffer.from(publicKey, 'base64').toString('utf8').trim().split(/\r?\n/);
  const sigLines = Buffer.from(feed.repertica_schema_signature, 'base64').toString('utf8').trim().split(/\r?\n/);
  const pub = Buffer.from(pubLines[1], 'base64');
  const signature = Buffer.from(sigLines[1], 'base64');
  const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]) });
  const message = schemaManifest(feed, feed.repertica_schema_version);
  assert.equal(verifySchemaSignature(publicKey, feed.repertica_schema_signature, message), true);
  assert.equal(verifySchemaSignature('', feed.repertica_schema_signature, message), false);
  const otherKeyBytes = Buffer.from(pubLines[1], 'base64');
  otherKeyBytes[otherKeyBytes.length - 1] ^= 1;
  const otherKey = Buffer.from(`${pubLines[0]}\n${otherKeyBytes.toString('base64')}\n`).toString('base64');
  assert.equal(verifySchemaSignature(otherKey, feed.repertica_schema_signature, message), false);
  assert.equal(verifySchemaSignature(publicKey, feed.repertica_schema_signature, Buffer.from('different')), false);
  const digest = signature[1] === 68 ? createHash('blake2b512').update(message).digest() : message;
  assert.ok(pub.subarray(2, 10).equals(signature.subarray(2, 10)));
  assert.ok(verify(null, digest, key, signature.subarray(10)));
  assert.ok(verify(null, Buffer.concat([signature.subarray(10), Buffer.from(sigLines[2].slice(17))]), key, Buffer.from(sigLines[3], 'base64')));
  const altered = structuredClone(feed); altered.platforms['windows-x86_64'].url += '?changed=1';
  const changedDigest = createHash('blake2b512').update(schemaManifest(altered, 30)).digest();
  assert.equal(verify(null, changedDigest, key, signature.subarray(10)), false);
});

test('schema attestation sorts platforms and refuses ambiguous or malformed values', () => {
  const feed = { version: '0.1.12', platforms: { 'windows-x86_64': { url: 'w', signature: 's' }, 'darwin-aarch64': { url: 'd', signature: 's' } } };
  const content = schemaManifest(feed, 30).toString();
  assert.ok(content.indexOf('darwin-aarch64\t') < content.indexOf('windows-x86_64\t'));
  assert.throws(() => schemaManifest(feed, 0));
  assert.throws(() => schemaManifest({ ...feed, version: '0.1.12\n30' }, 30));
  assert.throws(() => schemaManifest({ ...feed, platforms: { 'unsafe\nplatform': { url: 'a', signature: 's' } } }, 30));
});
