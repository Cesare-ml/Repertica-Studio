import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SitePublisher, optionKeys } from '../src/app/site-publisher.ts';

const options = Object.fromEntries(optionKeys.map(k => [k, false]));
const artwork = {id:'a', title:'Untitled', image_path:'local.webp', notes:'private', buyer:'sensitive'};
const empty = {session:'s1', origin:null, siteId:null, rows:[], error:null};
const linked = {...empty, session:'s2', origin:'https://atelier.example', siteId:'site-123'};
const published = {artworkId:'a', publicId:'f'.repeat(32), revision:1, visible:true, state:'published', options};
const visible = {...linked, rows:[published]};
const hidden = {...published, visible:false, state:'private', options:{...options, includePrice:true}};
function setup(t, respond, confirm = async () => true) {
  const c = {signedIn:true, revision:1, language:'it', online:true, tester:true};
  const calls = [];
  let time = 10_000;
  const view = new SitePublisher(async req => {
    calls.push(req);
    return respond(req);
  }, () => ({...c}), () => {}, confirm, () => time);
  t.after(() => view.destroy());
  return {view, calls, c, wait: ms => {time += ms;}};
}

test('activation requires a signed-in verified tester, an online start and native approval', async t => {
  const {view,c,calls} = setup(t, () => {throw 'pilot_denied';});
  for (const state of [{signedIn:false}, {signedIn:true,tester:null}, {tester:false}, {tester:true,online:false}]) {
    Object.assign(c, state);
    await view.tick(true);
    assert.equal(view.ready,false);
    assert.equal(view.origin,null);
  }
  assert.equal(calls.length,0);
  c.online = true;
  await view.tick();
  assert.deepEqual(calls,[{action:'status'}]);
  assert.equal(view.ready,false);
});

test('a malformed or missing grant never enables the pilot', async t => {
  for (const bad of [null, {}, {...linked, session:''}, {...linked,origin:'http://atelier.example'},
    {...visible,rows:[published,published]}, {...visible,rows:[{...published,state:'toString'}]},
    {...visible,rows:[{...published,options:{}}]}]) {
    const {view,calls} = setup(t, () => bad);
    await view.tick();
    assert.equal(view.ready,false);
    assert.equal(calls.length,1);
  }
});

test('ignore a stale native response after logout, account change, denial or teardown', async t => {
  for (const change of ['logout','switch','denied','destroy']) {
    let finish;
    const {view,c} = setup(t, req => req.action==='status' ? visible : new Promise(resolve => {finish=resolve;}));
    const pending=view.tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(view.origin, linked.origin);
    if (change==='logout') c.signedIn=false;
    if (change==='switch') {c.revision++;c.tester=null;}
    if (change==='denied') c.tester=false;
    if (change==='destroy') view.destroy();
    view.sessionChanged();
    finish(visible);
    await pending;
    assert.equal(view.ready,false);
    assert.equal(view.selected('a'),false);
    assert.equal(view.busy,false);
  }
});

test('connect checks HTTPS origin, prompts before sending, clears the key and uses the latest session', async t => {
  const token='c'.repeat(64);
  let yes=false;
  const prompts=[];
  const {view,calls}=setup(t, req => ['connect','sync'].includes(req.action) ? linked : empty,
    async message => {prompts.push(message);return yes;});
  await view.tick();
  for(const url of ['http://atelier.example','https://bad@atelier.example','https://atelier.example/path',
      'https://atelier.example/?','https://atelier.example/../','https://atelier.example#']) {
    const key={value:token};
    view.address=url;
    await view.connect(key);
    assert.equal(key.value,'');
  }
  view.address='https://Atelier.Example/';
  await view.connect({value:'x'.repeat(64)});
  assert.equal(prompts.length,0);
  await view.connect({value:token});
  assert.equal(calls.length,1);
  assert.ok(prompts[0].includes(linked.origin));
  assert.equal(prompts[0].includes(token),false);
  yes=true;
  const key={value:token};
  await view.connect(key);
  assert.equal(key.value,'');
  assert.equal(JSON.stringify(view,(key,value)=>key==='expiry' ? null : value).includes(token),false);
  assert.deepEqual(calls[1],{action:'connect',origin:linked.origin,token,session:'s1'});
  assert.deepEqual(calls[2],{action:'sync',session:'s2'});
  yes=false;
  await view.disconnect();
  assert.equal(calls.length,3);
  assert.match(prompts.at(-1), /resteranno visibili/);
  yes=true;
  await view.disconnect();
  assert.deepEqual(calls.at(-1),{action:'disconnect',session:'s2'});
  assert.equal(view.origin,null);
});

test('one paste fills the private connection but only a separate confirmation sends the key', async t => {
  const token = 'b'.repeat(64), field = { value: '' };
  const {view,calls} = setup(t, req => req.action === 'status' ? empty : linked, async prompt => {
    assert.ok(prompt.includes(linked.origin));
    assert.ok(!prompt.includes(token));
    return true;
  });
  const paste = data => {
    let blocked = false;
    view.pasteConnection({preventDefault: () => {blocked=true;}, clipboardData:{getData: () => data}}, field);
    assert.equal(blocked,true);
  };
  paste(linked.origin+'\n'+token);
  assert.equal(field.value,'');
  await view.tick();
  for (const data of ['http://atelier.example\n'+token,linked.origin+'\nabc',linked.origin+'\n'+token+'\nextra']) {
    paste(data);
    assert.equal(field.value,'');
    assert.equal(view.address,'');
    assert.ok(view.error);
  }
  view.address='https://other.example';
  paste(linked.origin+'\n'+token);
  assert.equal(view.error,'wrongWebsite');
  assert.equal(field.value,'');
  assert.equal(view.address,'https://other.example');
  view.address='';
  paste(linked.origin);
  paste(token);
  assert.equal(field.value,token);
  assert.equal(view.address,linked.origin);
  field.value='';
  view.address='';
  paste(linked.origin+'\r\n'+token);
  assert.equal(field.value,token);
  assert.equal(view.address,linked.origin);
  assert.equal(JSON.stringify(view,(k,v)=>k==='expiry' ? null : v).includes(token),false);
  assert.deepEqual(calls,[{action:'status'}]);
  await view.connect(field);
  assert.equal(field.value,'');
  assert.equal(view.origin,linked.origin);
  assert.deepEqual(calls[1], {action:'connect',origin:linked.origin,token,session:empty.session});
});

test('view on site uses confirmed public IDs only and disappears with the grant', async t => {
  for (const row of [published, hidden, {...published,state:'pending-publish'},
    {...hidden,state:'pending-remove'}, {...published,state:'conflict'}]) {
    const {view,c} = setup(t, () => ({...linked,rows:[row]}));
    await view.tick();
    assert.equal(view.publishedUrl('a'), row === published ? linked.origin+'/opere/'+row.publicId : null);
    assert.equal(view.publishedUrl('other'),null);
    c.tester=false;
    assert.equal(view.publishedUrl('a'),null);
  }
});

test('connection guidance and recovery steps are localized in every interface language', async t => {
  const {view,c} = setup(t, () => empty);
  await view.tick();
  for (const language of ['it','en','fr','es','de']) {
    c.language=language;
    for (const key of ['preview','choose','check','setup','invalidAddress','invalidKey','wrongWebsite',
      'descriptionLong','imagesLarge','network','browserFailed']) assert.ok(view.text(key).length>20);
    assert.ok(view.text('choose').includes(view.text('publish')));
    assert.ok(view.text('check').includes(view.text('remove')));
  }
});

test('new and withdrawn works require explicit review and default all optional fields off', async t => {
  for(const initial of [linked,{...linked,rows:[hidden]}]){
    const {view,calls,c}=setup(t,()=>initial);
    await view.tick();
    c.online=false;
    assert.equal(view.selected('a'),false);
    await view.toggle(artwork);
    assert.deepEqual(view.review.options,{includePrice:false,includeDescription:false,includeStatus:false,includeGallery:false,includeTranslations:false});
    assert.equal(calls.length,2);
    view.review.options.includeGallery=true;
    await view.save(view.review);
    assert.deepEqual(calls[2],{action:'set',artworkId:'a',options:{...options,includeGallery:true},session:'s2'});
    assert.equal(view.review,null);
  }
});

test('offline withdrawal stays pending until acknowledged and uses the current grant', async t => {
  const waiting = {...linked,rows:[{...hidden,state:'pending-remove'}]};
  let snapshot=visible;
  const {view,c,calls}=setup(t,req => req.action==='set' ? waiting : snapshot);
  await view.tick();
  c.online=false;
  await view.toggle(artwork);
  assert.deepEqual(calls.at(-1),{action:'set',artworkId:'a',options:null,session:'s2'});
  assert.equal(view.selected('a'),false);
  assert.equal(view.pendingCount,1);
  assert.match(view.status('a'),/ancora visibile/);
  c.online=true;
  snapshot={...linked,rows:[hidden]};
  await view.tick(true);
  assert.equal(view.pendingCount,0);
  assert.equal(view.status('a'),'Privata');
});

test('serialized sync drains batches but stops on errors, then retries explicitly', async t => {
  let batch=0;
  const waiting = {...linked,rows:[{...published,state:'pending-publish'}]};
  const {view,calls}=setup(t,req => req.action==='status' ? waiting :
    [waiting,{...waiting,error:'site_unauthorized'},visible][batch++]);
  await Promise.all([view.tick(),view.tick()]);
  assert.equal(batch,2);
  assert.ok(view.error);
  assert.equal(view.pendingCount,1);
  await view.tick();
  assert.equal(batch,2);
  await view.tick(true);
  assert.equal(view.status('a'),'Pubblicata');
  assert.equal(view.error,null);
  assert.equal(calls.length,4);
});

test('conflicts including deleted artwork can be withdrawn only after confirmation', async t => {
  let yes=false;
  const conflict={...linked,rows:[{...hidden,state:'conflict'}]};
  const {view,calls}=setup(t,req=>req.action==='set' ? linked : conflict,async()=>yes);
  await view.tick();
  assert.equal(view.conflicts[0].publicId,hidden.publicId);
  await view.remove('a');
  assert.equal(calls.length,2);
  yes=true;
  await view.remove('a');
  assert.deepEqual(calls[2],{action:'set',session:'s2',artworkId:'a',options:null});
});

test('loss of access is immediate and a transport failure cannot extend offline access', async t => {
  for(const error of ['network_unavailable','pilot_denied','session_changed','site_link_changed']) {
    let failed=false;
    const {view,wait,c}=setup(t,()=>{if(failed)throw error;return visible;});
    await view.tick();
    failed=true;
    wait(290_000);
    await view.tick();
    if (error==='network_unavailable') {
      assert.equal(view.ready,true);
      c.online=false;
      wait(10_001);
    }
    assert.equal(view.ready,false);
    assert.equal(view.origin,null);
  }
});

test('production and standard accounts have no entry points, secrets are not bound to the form model', () => {
  const app=readFileSync(new URL('../src/app/app.component.ts',import.meta.url),'utf8');
  const html=readFileSync(new URL('../src/app/app.component.html',import.meta.url),'utf8');
  assert.match(app,/publisherEnabled = isDevMode\(\) && isTauri\(\)/);
  assert.match(app,/invoke<unknown>\('site_pilot_available'\).*=== true/);
  assert.match(app,/signedIn: this.publisherEnabled && this.auctionOnline.status.signedIn/);
  assert.match(app,/clearInterval\(this.publisherInterval\)/);
  assert.match(html,/<div \*ngIf="website.ready"/);
  assert.match(html,/<td \*ngIf="website.ready"/);
  assert.match(html,/<ng-container \*ngIf="website.origin as origin; else unlinkedWebsite">/);
  assert.match(html,/website.text\('notConnected'\)/);
  assert.match(html,/\(click\)="goToSettings\('profile'\)"[^>]*>\{\{ website.text\('linkSite'\)/);
  assert.match(html,/\(click\)="website.open\(a\)"[^>]*website.text\('publish'\)/);
  assert.match(html,/\(click\)="website.remove\(a.id\)"[^>]*website.text\('remove'\)/);
  const keyInput=html.match(/<input #publishKey [^>]*>/)?.[0];
  assert.match(keyInput,/type="password"/);
  assert.doesNotMatch(keyInput,/ngModel|\[value\]/);
  assert.match(keyInput,/website.pasteConnection\(\$event, publishKey\)/);
  assert.match(html,/navigate\('artworks'\)[^>]*>\{\{ website.text\('archive'\)/);
  assert.match(html,/website\.publishedUrl\(a\.id\)[^>]*visitWebsite\(a\.id\)/);
});

test('changing the destination or account during the native prompt cancels the request', async t => {
  for (const target of ['origin','account']) {
    let answer;
    const {view,c,calls}=setup(t,()=>empty,()=>new Promise(resolve => {answer=resolve;}));
    await view.tick();
    view.address=linked.origin;
    const field={value:'a'.repeat(64)};
    const request=view.connect(field);
    assert.equal(field.value,'');
    if(target==='origin') view.address='https://other.example';
    else {c.signedIn=false;c.revision++;view.sessionChanged();}
    answer(true);
    await request;
    assert.deepEqual(calls,[{action:'status'}]);
  }
});

test('the review expires on archive changes and explicit revocation', async t => {
  const {view,c,calls}=setup(t,()=>visible);
  await view.tick();
  view.open(artwork);
  const first=view.review;
  assert.ok(first);
  view.archiveChanged();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.review,null);
  await view.save(first);
  view.open(artwork);
  const second=view.review;
  c.tester=false;
  view.sessionChanged();
  await view.save(second);
  assert.equal(view.review,null);
  assert.equal(calls.some(req=>req.action==='set'),false);
});

test('unknown remote records block linking and show a recovery hint', async t => {
  const {view,calls} = setup(t,req => {
    if (req.action === 'connect') throw 'site_recovery';
    return empty;
  });
  await view.tick();
  view.address = linked.origin;
  await view.connect({value:'b'.repeat(64)});
  assert.equal(view.origin,null);
  assert.equal(view.error,'recovery');
  assert.equal(calls.length,2);
});

test('membership is explicit, scoped to published site suggestions, and clears without withdrawal', async t => {
  let rows = [
    {...published, options:{...options, collections:['Paesaggi', 'Cieli']}},
    {...hidden, artworkId:'b', options:{...options, collections:['Withdrawn']}},
    {...published, artworkId:'c', state:'pending-publish', options:{...options, collections:['Pending']}}
  ];
  const {view,c,calls}=setup(t, req => {
    if (req.action==='set') rows = [{...published,options:req.options}];
    return {...linked,rows};
  });
  await view.tick();
  c.online=false;
  view.open({...artwork,id:'b',collections:['Private archive tag']});
  assert.deepEqual(view.review.collections,[]);
  assert.deepEqual(view.review.suggestions,['Cieli','Paesaggi']);
  view.open(artwork);
  assert.deepEqual(view.review.collections,['Paesaggi','Cieli']);
  view.review.collections[0]='Cancelled';
  view.open(artwork);
  assert.deepEqual(view.review.collections,['Paesaggi','Cieli']);
  view.review.collections=['Paesaggi','Estate, 2026','夏'];
  const draft=view.review;
  await view.save(draft);
  draft.collections[0]='Too late';
  assert.deepEqual(calls.at(-1).options,{...options,collections:['Paesaggi','Estate, 2026','夏']});
  view.open(artwork);
  assert.deepEqual(view.review.collections,['Paesaggi','Estate, 2026','夏']);
  view.review.collections=[];
  await view.save(view.review);
  assert.deepEqual(calls.at(-1),{action:'set',session:linked.session,artworkId:'a',options});
  assert.equal(view.selected('a'),true);
});

test('malformed collection names are rejected in snapshots and draft edits with no queued write', async t => {
  const {view,c,calls}=setup(t,()=>linked);
  await view.tick();
  c.online=false;
  view.open(artwork);
  for(const names of [null,'single',[5],[''],[' a'],['a '],['x','x'],['X\u2029Y'],['\ud800'],
    ['a\nb'],['a\u0085b'],['🌊'.repeat(81)],Array.from({length:9},(_,i)=>String(i))]) {
    view.review.collections=names;
    assert.equal(view.collectionsValid,false);
    await view.save(view.review);
    assert.ok(view.review);
    const bad=setup(t,()=>({...linked,rows:[{...published, options:{...options,collections:names}}]}));
    await bad.view.tick();
    assert.equal(bad.view.ready,false);
  }
  assert.equal(calls.some(req=>req.action==='set'),false);
  view.review.collections=['🌊'.repeat(80),'Cieli','cieli','1','2','3','4','5'];
  assert.equal(view.collectionsValid,true);
  await view.save(view.review);
  assert.equal(calls.at(-1).options.collections.length,8);
});
