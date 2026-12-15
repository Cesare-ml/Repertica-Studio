import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shopHeading, StudioShopAccess } from '../src/app/studio-shop-access.ts';

test('the preview title accepts a plain optional domain without a URL, credentials or path', () => {
  assert.equal(shopHeading('studio.example.test'), 'studio.example.test');
  for (const raw of [null,undefined,123,'','https://studio.example','studio.example/path','guest@studio.example',
    'studio.example:4301','studio..example','studio.example\n','<svg>','a'.repeat(64)+'.test']) {
    assert.equal(shopHeading(raw),'Il mio negozio');
  }
});

test('no account, untrusted answers, other testers and missing commands never reveal the shop', async () => {
  const events=[];
  let calls=0;
  let answer=false;
  const access=new StudioShopAccess(async()=>{calls++;if(answer===null)throw Error('offline');return answer;},x=>events.push(x));
  await access.refresh(1,false);
  assert.equal(calls,0);
  for(answer of [null,false,1,'true',{canTestAuctions:true},{email:'owner@example.test'}]) await access.refresh(1,true);
  assert.deepEqual(events,[]);
  answer=true;
  await access.refresh(2,true);
  await access.refresh(2,true);
  assert.deepEqual(events,[true]);
  answer=false;
  await access.refresh(2,true);
  assert.deepEqual(events,[true,false]);
});

test('sign-out or a new account invalidates pending owner checks and revokes an open page immediately', async()=>{
  const results=[], events=[];
  const access=new StudioShopAccess(()=>new Promise(resolve=>results.push(resolve)),x=>events.push(x));
  const owner=access.refresh(1,true);
  await access.refresh(2,false);
  results.shift()(true); await owner;
  assert.deepEqual(events,[]);
  const valid=access.refresh(3,true);results.shift()(true); await valid;
  const stale=access.refresh(3,true);
  const other=access.refresh(4,true);
  assert.deepEqual(events,[true,false]);
  results.shift()(true);results.shift()(false);
  await Promise.all([stale,other]);
  const last=access.refresh(5,true); access.destroy();results.shift()(true);await last;
  assert.deepEqual(events,[true,false]);
});

test('Studio uses its existing sign-in, window and issuer, never a launch command or local email',()=>{
  const src=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
  const app=src('src/app/app.component.ts'), html=src('src/app/app.component.html');
  assert.match(app,/invoke<unknown>\('private_shop_available'\)/);
  assert.match(app,/if \(section === 'shop' && !this.shopVisible\) return/);
  assert.match(html,/section === 'shop' && shopVisible && auctionOnline.status.signedIn/);
  assert.doesNotMatch(html,/rp-shop-inbox/);
  const component=src('src/app/studio-shop.component.ts');
  assert.match(component,/private_shop_pilot/);
  assert.match(component,/shopHeading\(status\.shopDomain\)/);
  assert.match(component,/response\.siteId !== this\.siteId/);
  assert.match(src('src/app/studio-shop.component.html'),/id="shop-title">\{\{ heading \}\}/);
  assert.doesNotMatch(component,/auction_sign_in|localStorage|\.exe|email|window\.open/);
  const pilot=src('src-tauri/src/site_pilot.rs');
  assert.match(pilot,/if !crate::studio_shop::primary\(window.label\(\)\)/);
  assert.match(pilot,/let verified = authorize\(&auth, true\)/);
  assert.match(pilot,/if private \{ SHOP.lock\(\).await \} else \{ PILOT.lock\(\).await \}/);
  const core=src('src-tauri/src/studio_shop.rs');
  assert.match(core,/PrivateStore \{ db, _lock: lock \}/);
  assert.match(core,/app\.try_state::<PrivateStore>\(\)/);
  assert.match(src('src-tauri/src/studio_shop/artworks.rs'),/task.state::<Database>\(\).directory.clone\(\)/);
});

test('ordinary releases keep the shop commands, separate storage and account restrictions',()=>{
  const src=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
  const entry=src('src-tauri/src/lib.rs'), commandList=entry.split('tauri::generate_handler![')[1].split(']')[0];
  for(const name of ['private_shop_available','private_shop_pilot','private_shop_close','shop_window','shop_artworks']){
    assert.ok(commandList.includes('::'+name+','),name);
  }
  assert.doesNotMatch(entry,/feature\s*=\s*"(?:studio-shop|shop-lab)"/);
  assert.match(entry,/webview_ref\(\).label\(\) == "main"/);
  assert.match(entry,/accounts.permits\(invoke.message.command\(\)\)/);
  assert.match(src('src-tauri/src/accounts.rs'),/studio_shop::revoke\(app\);[\s\S]*app.request_restart\(\)/);
  const runtime=src('src-tauri/src/studio_shop/runtime.rs');
  assert.match(runtime,/local_data_dir\(\)/);
  assert.match(runtime,/join\("runtime-v1"\)/);
  assert.match(runtime,/const MANIFEST: &str = "[0-9a-f]{64}"/);
  const core=src('src-tauri/src/studio_shop.rs');
  assert.match(core,/pack.verified_folder\(\)\?/);
  assert.doesNotMatch(core,/current_exe\(/);
  for(const cfg of ['tauri.conf.json','tauri.release.conf.json']){
    const config=JSON.parse(src('src-tauri/'+cfg));
    const assets=JSON.stringify([config.bundle?.resources,config.bundle?.externalBin]);
    assert.doesNotMatch(assets,/runtime-v1|preview-v1|node[.]exe|shop[\\/]/i);
  }
});

// The installer leaves provisioned packages on disk. A new pin must not silently
// strand an older installation. Keep this release check independent of the current
// pin names and order. The real package and account mapping stay off the build host.
test('Studio upgrades keep support for previously provisioned shop packages',()=>{
  const read=name=>readFileSync(new URL('../src-tauri/src/'+name,import.meta.url),'utf8');
  const runtime=read('studio_shop/runtime.rs');
  const pins=new Map(Array.from(runtime.matchAll(/const\s+(\w+)\s*:\s*&str\s*=\s*"([0-9a-f]{64})"/g),
    ([,name,digest])=>[name,digest]));
  const loader=runtime.match(/fn from_profile\([\s\S]*?\n    \}/)?.[0] ?? '';
  const accepted=new Set(Array.from(loader.matchAll(/Self::load\(\s*profile\s*,\s*(\w+)\s*,?\s*\)/g),
    ([,name])=>pins.get(name)));
  for(const digest of [
    '5343b17a3b5867fb0c46686a07268af01b47dbe6da66dce26050afadf0d19671',
    '4b4962e7ce2590cc986dfecc538ce823f9456bdc03defb356e5a73e09d2c2366',
    'ebad1bae87b968463b8edde9b8ac383c82edf915fc836eaa8f1f81bc23f68255',
    '5648aab97533d42c13c95d73aefc500bd332fa8cb0827829de87367f36a563f7',
  ]) assert.ok(accepted.has(digest),'Upgrade drops support for package '+digest.slice(0,8));
  assert.match(runtime,/Runtime::from_profile\(&dir\)/);
  assert.match(runtime,/m\.protocol\s*!=\s*1\b/);
});

test('upgrades preserve the private storage path and check the same verified account',()=>{
  const read=name=>readFileSync(new URL('../src-tauri/src/'+name,import.meta.url),'utf8');
  const core=read('studio_shop.rs');
  assert.match(core,/const PROFILE: &str = "it\.repertica\.studio\.shoplab"/);
  assert.match(core,/join\("preview-v1"\)/);
  assert.match(core,/primary && !locked && owner && archive_matches/);
  const pilot=read('site_pilot.rs');
  assert.match(pilot,/shop_owner\(response\.status, &response\.body, &bearer, &pack\.manifest\.owner\)/);
  assert.match(pilot,/permitted\(status, response\) && auction_online::account_binding\(bearer\)\.as_deref\(\) == Some\(owner\)/);
});
