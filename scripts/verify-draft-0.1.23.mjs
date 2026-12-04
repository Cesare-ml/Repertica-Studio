import { createHash } from 'node:crypto';
import { schemaManifest, verifySchemaSignature } from './update-schema-manifest.mjs';

const repo = 'Cesare-ml/Repertica-Studio', tag = 'v0.1.23', version = '0.1.23';
const windowsOnly = process.argv[2] === '--windows-only';
const token = process.env.GITHUB_TOKEN, publicKey = process.env.REPERTICA_UPDATER_PUBLIC_KEY;
if (!token || !publicKey) throw Error('Verification configuration unavailable');
const headers = { Authorization:`Bearer ${token}`, 'X-GitHub-Api-Version':'2022-11-28', 'User-Agent':'repertica-draft-verification' };
async function get(url, accept) {
  const res = await fetch(url, {headers:{...headers,Accept:accept},redirect:'follow'});
  if (!res.ok) throw Error(`GitHub returned HTTP ${res.status}`);
  return res;
}
const api = `https://api.github.com/repos/${repo}`;
const ref=await (await get(`${api}/git/ref/tags/${tag}`,'application/vnd.github+json')).json();
if(ref.object?.type!=='commit'||ref.object.sha!=='d44613bbc2f0070ce05f61829d483a4c95878c40') throw Error('Unexpected release commit');
// The by-tag endpoint serves published releases only; look for the draft in
// the authenticated release listing without ever changing it.
const releases = await (await get(`${api}/releases?per_page=100`,'application/vnd.github+json')).json();
if (!Array.isArray(releases)) throw Error('Invalid release listing');
const matches = releases.filter(r=>r.tag_name===tag);
if (matches.length!==1 || !matches[0].draft || matches[0].prerelease) throw Error('Expected draft not visible to read-only token');
const release=matches[0];
const byName = new Map(release.assets.map(a=>[a.name,a]));
if (byName.size !== release.assets.length) throw Error('Duplicate asset names');
const previouslyVerified = {
  'Repertica.Studio_0.1.23_x64_en-US.msi':'783839e9b559c4c0e2f1beebe1af954aaaa9391ab9d73c66eb767f1dd6917ff8',
  'Repertica.Studio_0.1.23_x64-setup.exe':'10fa452512fbc3ae6450a6720f999251025ad2cc80f1c1c8dae0f60db278897b',
  'Repertica.Studio_aarch64.app.tar.gz':'9abe4bc307d22023c77d2df1af684f043c2ce89c87f118647a758e50af266d9b',
  'Repertica.Studio_0.1.23_aarch64.dmg':'e69ef869bcf5e9a2a9be56a859d0c6e0bdab0fcaf3d11b46e54ae76696113145',
  'Repertica.Studio_x64.app.tar.gz':'42623c61238666083ccf76c0209fff83e56ca5fe7d5e06055c04ebea53ec9ec6',
  'Repertica.Studio_0.1.23_x64.dmg':'7a732a72d330c543ca6cc3544592725950db43fbdc2d47fe33481223785f1545',
  'latest.json':'aca9d764e69def6fc230f4139c6a24207fa392394175acc360745a175154e99b',
};
async function asset(name) {
  const a=byName.get(name);
  if (!a || a.state!=='uploaded' || !Number.isSafeInteger(a.size) || a.size<1 || a.size>100_000_000) throw Error(`Missing or invalid asset: ${name}`);
  const response=await get(`${api}/releases/assets/${a.id}`,'application/octet-stream');
  const b=Buffer.from(await response.arrayBuffer());
  if (b.length!==a.size || a.digest!==`sha256:${createHash('sha256').update(b).digest('hex')}`) throw Error(`Asset digest mismatch: ${name}`);
  if (previouslyVerified[name] && previouslyVerified[name]!==createHash('sha256').update(b).digest('hex')) throw Error(`Previously verified asset changed: ${name}`);
  return b;
}
const feedBytes=await asset('latest.json');
console.log(`Feed sha256:${createHash('sha256').update(feedBytes).digest('hex')}`);
const feed=JSON.parse(feedBytes.toString('utf8'));
if (feed.version!==version) throw Error('Unexpected feed version');
if (!windowsOnly) {
  if (feed.repertica_schema_version!==30 || !verifySchemaSignature(publicKey,feed.repertica_schema_signature,schemaManifest(feed,30))) throw Error('Invalid signed feed/schema');
  console.log('Signed update feed verified; schema=30');
} else console.log('Checking Windows artifacts only; full feed attestation remains pending.');
const expected={
  'windows-x86_64':`Repertica.Studio_${version}_x64_en-US.msi`,
  'windows-x86_64-msi':`Repertica.Studio_${version}_x64_en-US.msi`,
  'windows-x86_64-nsis':`Repertica.Studio_${version}_x64-setup.exe`,
  'darwin-aarch64':'Repertica.Studio_aarch64.app.tar.gz',
  'darwin-aarch64-app':'Repertica.Studio_aarch64.app.tar.gz',
  'darwin-x86_64':'Repertica.Studio_x64.app.tar.gz',
  'darwin-x86_64-app':'Repertica.Studio_x64.app.tar.gz'
};
if (!windowsOnly && Object.keys(feed.platforms).sort().join('|')!==Object.keys(expected).sort().join('|')) throw Error('Unexpected platform list');
const verified = new Map();
for (const [platform,name] of Object.entries(expected)) {
  if (windowsOnly && !platform.startsWith('windows-')) continue;
  const p=feed.platforms[platform], u=new URL(p.url);
  if (u.origin!=='https://github.com' || u.pathname!==`/${repo}/releases/download/${tag}/${name}` || u.search || u.hash) throw Error(`Invalid package URL: ${platform}`);
  if (!verified.has(name)) {
    const [payload,signature]=await Promise.all([asset(name),asset(`${name}.sig`)]);
    const sig=signature.toString('utf8').trim();
    if (sig!==p.signature.trim() || !verifySchemaSignature(publicKey,sig,payload)) throw Error(`Invalid package signature: ${name}`);
    verified.set(name,{sig,sha:createHash('sha256').update(payload).digest('hex')});
    console.log(`Verified ${name} sha256:${verified.get(name).sha}`);
  } else if (p.signature.trim()!==verified.get(name).sig) throw Error(`Inconsistent signature: ${platform}`);
}
for (const name of windowsOnly ? [] : [`Repertica.Studio_${version}_aarch64.dmg`,`Repertica.Studio_${version}_x64.dmg`]) {
  const b=await asset(name);
  console.log(`Digest verified ${name} sha256:${createHash('sha256').update(b).digest('hex')}`);
}
