// The artist's public page (Repertica-auctions docs/ARTIST_API_V1.md, "Pagina artista"): what is read, what is sent and the
// limits checked before sending. Photos and cover are set from the site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProfile } from '../src/app/auction-contract.ts';
import { createArtistV1Transport } from '../src/app/auction-http-transport.ts';
import { createAuctionManager } from '../src/app/auction-manager.ts';

const profile = (extra = {}) => ({ tenantId: 'artist-a', slug: 'artist-a', name: 'Artist A', country: 'IT', published: true, tagline: 'Pittore di fichi', city: 'Portomaggiore',
  bioIt: 'Dipingo frutta e luce.', bioEn: null, links: [{ label: 'Sito', url: 'https://example.test/' }], avatar: null, cover: { url: '/api/catalog/images/x.webp', width: 1, height: 1 }, ...extra });
const plain = value => JSON.parse(JSON.stringify(value));

test('profile: read as the server has it; photos only as present or not; bad shapes are refused', () => {
  const p = parseProfile(profile());
  assert.deepEqual([p.name, p.slug, p.published, p.tagline, p.city, p.bioIt, p.bioEn, p.hasAvatar, p.hasCover], ['Artist A', 'artist-a', true, 'Pittore di fichi', 'Portomaggiore', 'Dipingo frutta e luce.', null, false, true]);
  assert.deepEqual(plain(p.links), [{ label: 'Sito', url: 'https://example.test/' }]);
  const empty = parseProfile(profile({ tagline: null, city: null, bioIt: null, links: [] }));
  assert.deepEqual([empty.tagline, empty.city, empty.bioIt, empty.links.length], [null, null, null, 0]);
  for (const bad of [profile({ links: 'x' }), profile({ links: new Array(7).fill({ label: 'Sito', url: 'https://example.test/' }) }), profile({ links: [{ label: 'Sito', url: 'http://example.test/' }] }),
    profile({ links: [{ label: 'S', url: 'https://example.test/' }] }), profile({ published: 'yes' }), profile({ tagline: 'ab' }), profile({ name: '' }), null])
    assert.throws(() => parseProfile(bad), /invalid_response/);
});

function recordingPort(answer) { const calls = []; return { calls, port: async request => { calls.push(request); return answer(request); } }; }

test('transport and manager: the profile of the selected artist, a key on the write, limits checked before sending', async () => {
  const { calls, port } = recordingPort(request => request.method === 'GET' ? { status: 200, body: profile() } : { status: 200, body: profile({ tagline: 'Nuova riga' }) });
  const transport = createArtistV1Transport(port, () => 'artist-a');
  const manager = createAuctionManager(transport, () => true);
  assert.equal((await manager.loadProfile()).name, 'Artist A');
  const fields = { tagline: '  Nuova   riga ', city: '', bioIt: 'Una biografia lunga abbastanza.', bioEn: '', links: [{ label: 'Sito', url: 'https://example.test/' }, { label: '', url: '' }] };
  const saved = await manager.saveProfile(fields);
  assert.deepEqual([saved.ok, saved.needsSignIn, saved.profile.tagline], [true, false, 'Nuova riga']);
  assert.deepEqual(calls.map(c => [c.method, c.path]), [['GET', '/api/artist/profile?tenantId=artist-a'], ['POST', '/api/artist/profile']]);
  assert.deepEqual(JSON.parse(calls[1].body), { tenantId: 'artist-a', tagline: 'Nuova riga', city: null, bioIt: 'Una biografia lunga abbastanza.', bioEn: null, links: [{ label: 'Sito', url: 'https://example.test/' }] });
  assert.match(calls[1].headers['Idempotency-Key'], /^profile-[0-9a-f]{36}$/);
  const base = { tagline: null, city: null, bioIt: null, bioEn: null, links: [] };
  for (const bad of [{ tagline: 'ab' }, { tagline: 'x'.repeat(121) }, { city: 'a' }, { bioIt: 'corta' }, { bioEn: 'x'.repeat(2001) }, { tagline: 'a<b>c' },
    { links: [{ label: 'Sito', url: 'http://example.test' }] }, { links: [{ label: 'Sito', url: 'https://a b.test' }] }, { links: [{ label: 'S', url: 'https://example.test' }] },
    { links: new Array(7).fill(0).map((_, i) => ({ label: 'Sito' + i, url: `https://example${i}.test` })) },
    { links: [{ label: 'Sito', url: 'https://example.test' }, { label: 'Altro', url: 'https://example.test' }] }])
    await assert.rejects(manager.saveProfile({ ...base, ...bad }), /invalid_profile/, JSON.stringify(bad).slice(0, 60));
  assert.equal(calls.length, 2, 'nothing was sent for an invalid page');
  const refused = createAuctionManager(createArtistV1Transport(recordingPort(() => ({ status: 400, body: { error: 'invalid_profile' } })).port, () => 'artist-a'), () => true);
  assert.deepEqual({ ...(await refused.saveProfile(base)) }, { ok: false, code: 'invalid_profile', needsSignIn: false, profile: null });
  const signedOut = createAuctionManager(createArtistV1Transport(recordingPort(() => ({ status: 401, body: {} })).port, () => 'artist-a'), () => true);
  assert.equal((await signedOut.saveProfile(base)).needsSignIn, true);
  await assert.rejects(createAuctionManager(transport, () => false).loadProfile(), /offline/);
  await assert.rejects(createArtistV1Transport(port, () => null).getProfile(), /tenant_not_selected/);
});
