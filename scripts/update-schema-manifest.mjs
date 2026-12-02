// Compatibility attestation for the standard Tauri updater feed. The separate
// signature covers every platform URL and package signature, not just a number
// in the (otherwise unsigned) feed.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';

const safe = value => typeof value === 'string' && value.length > 0 && value.length <= 16384 && !/[\r\n\t]/.test(value);
export function schemaManifest(feed, schema) {
  if (!feed || !safe(feed.version) || !Number.isSafeInteger(schema) || schema < 1 || schema > 1_000_000
    || !feed.platforms || typeof feed.platforms !== 'object' || Array.isArray(feed.platforms)) throw Error('Invalid update schema metadata');
  const keys = Object.keys(feed.platforms).sort();
  if (!keys.length || keys.length > 32) throw Error('Invalid platform list');
  let message = `repertica-update-schema-v1\n${feed.version}\n${schema}\n`;
  for (const key of keys) {
    const item = feed.platforms[key];
    if (!safe(key) || !/^[a-z0-9_-]+$/.test(key) || !item || !safe(item.url) || !safe(item.signature)) throw Error('Invalid platform metadata');
    message += `${key}\t${item.url}\t${item.signature}\n`;
  }
  return Buffer.from(message, 'utf8');
}

/** Verify the exact Tauri/minisign attestation before exposing it in the feed. */
export function verifySchemaSignature(encodedPublicKey, encodedSignature, message) {
  try {
    const publicLines = Buffer.from(encodedPublicKey.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
    const signatureLines = Buffer.from(encodedSignature.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
    if (publicLines.length !== 2 || signatureLines.length !== 4 || !signatureLines[2].startsWith('trusted comment: ')) return false;
    const publicBytes = Buffer.from(publicLines[1], 'base64');
    const signatureBytes = Buffer.from(signatureLines[1], 'base64');
    const globalSignature = Buffer.from(signatureLines[3], 'base64');
    if (publicBytes.length !== 42 || signatureBytes.length !== 74 || globalSignature.length !== 64
      || publicBytes.subarray(0, 2).toString('ascii') !== 'Ed'
      || !['Ed', 'ED'].includes(signatureBytes.subarray(0, 2).toString('ascii'))
      || !publicBytes.subarray(2, 10).equals(signatureBytes.subarray(2, 10))) return false;
    const key = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicBytes.subarray(10)]) });
    const content = signatureBytes[1] === 68 ? createHash('blake2b512').update(message).digest() : message;
    return verify(null, content, key, signatureBytes.subarray(10))
      && verify(null, Buffer.concat([signatureBytes.subarray(10), Buffer.from(signatureLines[2].slice(17))]), key, globalSignature);
  } catch { return false; }
}

function main([command, feedPath, manifestPath, inputPath]) {
  const feed = JSON.parse(readFileSync(feedPath, 'utf8'));
  if (command === 'prepare') {
    const source = readFileSync(inputPath, 'utf8');
    const matches = [...source.matchAll(/^pub const SCHEMA_VERSION: i64 = (\d+);$/gm)];
    if (matches.length !== 1) throw Error('Cannot identify the archive schema in this release');
    const schema = Number(matches[0][1]);
    writeFileSync(manifestPath, schemaManifest(feed, schema));
  } else if (command === 'finalize') {
    const schema = Number(readFileSync(manifestPath, 'utf8').split('\n')[2]);
    const signed = readFileSync(manifestPath);
    if (!schemaManifest(feed, schema).equals(signed)) throw Error('Feed changed after signing');
    const signature = readFileSync(inputPath, 'utf8').trim();
    if (!signature || !/^[A-Za-z0-9+/=]+$/.test(signature)) throw Error('Invalid attestation signature');
    if (!verifySchemaSignature(process.env.REPERTICA_UPDATER_PUBLIC_KEY || '', signature, signed)) throw Error('Schema signature does not match the configured public key');
    feed.repertica_schema_version = schema;
    feed.repertica_schema_signature = signature;
    writeFileSync(feedPath, JSON.stringify(feed, null, 2) + '\n');
  } else throw Error('Unknown update schema manifest action');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
