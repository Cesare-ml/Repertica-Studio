import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SitePublisher} from '../src/app/site-publisher.ts';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');

test('embedded shop uses the verified Studio bridge and reads the source archive without writes',()=>{
  const component=read('src/app/studio-shop.component.ts');
  assert.match(component,/\('private_shop_pilot', \{request\}\)/);
  assert.match(component,/\('shop_artworks', \{session, selection\}\)/);
  assert.match(component,/\('shop_window', \{session, desk\}\)/);
  assert.doesNotMatch(component,/localStorage|sessionStorage|fetch\(|Authorization|\.token\b|auction_sign_in/);
  assert.match(read('src-tauri/src/studio_shop/artworks.rs'),/SQLITE_OPEN_READ_ONLY/);
});

test('loopback permitted only for the dedicated shop, correct origin, site, verified session and lease',async t=>{
  const data={session:'approved',origin:'http://127.0.0.1:13781',siteId:'sample-studio-private',rows:[],error:null};
  for(const [privateShop,value,ok] of [
    [false,data,false],[true,data,true],[true,{...data,siteId:'demo-2'},true],
    [true,{...data,siteId:'invalid.domain'},false],[true,{...data,siteId:'a'.repeat(81)},false],
    [true,{...data,siteId:'---'},false],[true,{...data,siteId:null,origin:null},false],
    [true,{...data,origin:'http://127.0.0.1:4301'},false],[true,{...data,origin:'https://artist.example'},false]
  ]){
    const c={signedIn:true,revision:1,online:true,tester:true,language:'it'};
    let clock=5000;
    const calls=[];
    const p=new SitePublisher(async r=>{calls.push(r);return value;},()=>({...c}),()=>{},async()=>true,()=>clock,privateShop);
    t.after(()=>p.destroy());
    await p.tick(true);
    assert.equal(p.ready,ok);
    if(ok){
      await p.includeCopy('selected');
      assert.deepEqual(calls.find(r=>r.action==='set').options,{includeDescription:false,includeGallery:false,
        includePrice:true,includeStatus:true,includeTranslations:true});
      clock+=300001;
      assert.equal(p.ready,false);
    }
    c.signedIn=false;
    p.sessionChanged();
    assert.equal(p.origin,null);
    assert.equal(p.shop,null);
  }
});

test('a session is bound to the exact private site for sync and edits', async t=>{
  const original={session:'approved',origin:'http://127.0.0.1:13781',siteId:'sample-site',rows:[],error:null};
  for (const drift of [{siteId:'other-site'},{session:'new-session'}]) {
    for (const action of ['sync','set']) {
      const calls=[];
      const p=new SitePublisher(async request=>{
        calls.push(request.action);
        return request.action===action ? {...original,...drift}:original;
      },()=>({signedIn:true,revision:1,online:true,tester:true,language:'it'}),()=>{},async()=>true,Date.now,true);
      t.after(()=>p.destroy());
      await p.tick(true);
      if(action==='set'){
        assert.equal(p.ready,true);
        await p.includeCopy('a');
      }
      assert.equal(calls.at(-1),action);
      assert.equal(p.ready,false);
      assert.equal(p.origin,null);
      assert.equal(p.shop,null);
    }
  }
});
