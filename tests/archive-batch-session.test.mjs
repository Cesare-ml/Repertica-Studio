import test from 'node:test';
import assert from 'node:assert/strict';
import {BatchImportSession} from '../src/app/archive-batch-progress.ts';
const m='c'.repeat(64), a='a'.repeat(64), b='b'.repeat(64);
const plan=()=>({manifest_digest:m,packages:[{sha256:a,artworks:1},{sha256:b,artworks:2}]});
const preview=i=>({digest:i?b:a,artworks:Array.from({length:i?2:1},()=>({code:'synthetic'}))});
const transport=()=>({preflight:async()=>plan(),review:async(_d,_m,i)=>preview(i),commit:async(_d,_m,i)=>i?2:1});
test('pins folder, manifest, index and preview digest to each explicit commit',async()=>{
  const calls=[], t=transport();
  t.commit=async(...args)=>{calls.push(args);return args[2]?2:1;};
  const s=new BatchImportSession(t);
  await s.start('/chosen');
  await assert.rejects(s.commitReviewed(),/batch_phase/);
  await s.reviewNext();
  const exposed=s.preview;exposed.digest=b;
  s.state.packages[0].sha256=b;
  await s.commitReviewed();
  assert.deepEqual(calls,[['/chosen',m,0,a]]);
  assert.equal(s.state.imported,1);
  await assert.rejects(s.commitReviewed(),/batch_phase/);
  await s.reviewNext();await s.commitReviewed();
  assert.deepEqual(calls[1],['/chosen',m,1,b]);
  assert.deepEqual([s.state.phase,s.state.imported],['complete',3]);
});
test('rejects overlapping calls, cancellation and reset during an in-flight commit',async()=>{
  const t=transport();let finish;let writes=0;
  t.commit=()=>{writes++;return new Promise(resolve=>{finish=resolve;});};
  const s=new BatchImportSession(t);await s.start('/chosen');await s.reviewNext();
  const pending=s.commitReviewed();
  await assert.rejects(s.commitReviewed(),/batch_busy/);
  await assert.rejects(s.start('/other'),/batch_busy/);
  assert.throws(()=>s.stop(),/batch_busy/);
  assert.throws(()=>s.reset(true),/batch_busy/);
  finish(1);await pending;assert.equal(writes,1);assert.equal(s.state.imported,1);
});
test('failed review or inconsistent count cannot authorize a write',async()=>{
  const t=transport();t.review=async()=>({digest:a,artworks:[]});
  const s=new BatchImportSession(t);await s.start('/chosen');
  await assert.rejects(s.reviewNext(),/batch_changed/);
  assert.equal(s.preview,null);assert.equal(s.state.phase,'review');
  await assert.rejects(s.commitReviewed(),/batch_phase/);
  t.review=async()=>({digest:b,artworks:[{}]});
  await assert.rejects(s.reviewNext(),/batch_changed/);
  s.stop();s.reset();assert.equal(s.state,null);
});
test('lost reply or wrong count preserves confirmed earlier packages and forbids retry',async()=>{
  for(const fail of [async()=>{throw Error('lost');},async()=>0]){
    const t=transport();const s=new BatchImportSession(t);await s.start('/chosen');
    await s.reviewNext();await s.commitReviewed();await s.reviewNext();t.commit=fail;
    await s.commitReviewed();assert.deepEqual([s.state.phase,s.state.imported,s.state.next],['unknown',1,1]);
    await assert.rejects(s.reviewNext(),/batch_phase/);
    await assert.rejects(s.commitReviewed(),/batch_phase/);
    assert.throws(()=>s.reset(),/batch_phase/);
    s.reset(true);assert.equal(s.state,null);
  }
});
test('read-only preflight failure leaves no session; stopped review cannot write',async()=>{
  const t=transport();const s=new BatchImportSession(t);
  t.preflight=async()=>{throw Error('bad manifest');};
  await assert.rejects(s.start('/chosen'),/bad manifest/);assert.equal(s.busy,false);assert.equal(s.state,null);
  t.preflight=async()=>plan();await s.start('/chosen');await s.reviewNext();s.stop();
  assert.equal(s.preview,null);await assert.rejects(s.commitReviewed(),/batch_phase/);
});

test('desktop batch import wires explicit native selection, review and confirmation', async () => {
  const {readFileSync} = await import('node:fs');
  const source = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
  const host = source('src-tauri/src/lib.rs');
  const api = source('src/app/api.ts');
  const ui = source('src/app/app.component.ts');
  const html = source('src/app/app.component.html');
  const i18n = source('src/app/i18n.ts');
  for (const command of ['preflight_archive_batches','review_archive_batch','commit_archive_batch']) {
    assert.ok(host.includes('archive_import::batches::'+command));
    assert.ok(api.includes("'"+command+"'"));
  }
  assert.ok(ui.includes('directory:true, multiple:false'));
  assert.ok(ui.includes('await this.batchSession.commitReviewed()'));
  assert.ok(ui.includes("phase === 'unknown' && !(await confirmed"));
  assert.ok(ui.includes('this.batchState || !this.restoreCandidate'));
  assert.ok(html.includes('batchPreview || metadataImport'));
  assert.ok(html.includes("(click)=\"confirmReviewedBatch()\""));
  for (const key of ["Scegli cartella di migrazione","Ogni pacchetto richiede una conferma separata. I pacchetti già importati restano nell’archivio anche se interrompi la procedura.","Pacchetti confermati:","Pacchetto corrente:","Importazione della cartella completata.","Importazione interrotta. Le opere confermate restano nell’archivio.","Esito incerto: il pacchetto potrebbe essere già stato importato. Controlla l’archivio prima di proseguire.","Verifica il prossimo pacchetto","Interrompi importazione","Chiudi sessione di importazione","Importa pacchetto selezionato","Verifica del pacchetto non riuscita. Controlla la cartella e l’archivio.","Importare solo il pacchetto in anteprima? I pacchetti già importati non saranno annullati.","Ho controllato manualmente l’archivio e non ripeterò alla cieca il pacchetto incerto."]) {
    assert.equal(i18n.split(JSON.stringify(key)+':').length-1,4, key);
  }
});

test('import confirmation handlers wait, refuse cancellation and reject stale previews', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const methods = ['confirmReviewedBatch','resetBatchImport','confirmMetadataImport','restoreSelectedBackup'];
  for (const name of methods) {
    const start = source.indexOf('  async '+name+'(): Promise<void> {');
    assert.ok(start >= 0, name);
    const end = source.indexOf('\n  }', start);
    const code = source.slice(start, end+4).replace('(): Promise<void>', '()');
    for (const scenario of ['cancel','stale','accept']) {
      let answer, writes=0, cleared=0;
      const confirmed=()=>new Promise(resolve=>{answer=resolve;});
      const api={importArtworkMetadata:async()=>{writes++;return 1;},restoreBackup:async()=>{writes++;return {previousArchive:'synthetic'};}};
      const state = {phase:name==='resetBatchImport'?'unknown':'confirm',manifest:'manifest',next:0,imported:0,packages:[{sha256:'a',artworks:1}]};
      const batchPreview={digest:'a',artworks:[{}]};
      const host = {busy:false, initialized:true, section:'settings', settingsTab:name==='restoreSelectedBackup'?'backup':'export', batchState:name.includes('Batch')?state:null,
        batchPreview, metadataImport:{digest:'b',artworks:[{}]}, metadataSource:'source', restoreCandidate:{directory:'synthetic'},
        tr:x=>x, batchAction:async f=>f(), batchSession:{busy:false,state:structuredClone(state),preview:structuredClone(batchPreview),commitReviewed:async()=>{writes++;},reset:()=>{writes++;}},
        syncBatch(){}, refresh:async()=>{}, loadAllocationPlan:async()=>{}, loadSchedule:async()=>{}, closeGallery(){},
        clearMetadataImport(){cleared++;this.metadataImport=null;this.metadataSource=null;},
        change:{detectChanges(){}}, showMetadataImportError(e){throw e;}, error:e=>String(e)};
      const handler = new Function('confirmed','api','return ({'+code+'})')['call'](null,confirmed,api)[name];
      const pending=handler.call(host);
      assert.equal(writes,0,name+' before answer');
      assert.equal(cleared,0,name+' before answer');
      if(scenario==='stale') {
        if(name.includes('Batch')) host.batchState={...state};
        else if(name==='restoreSelectedBackup') host.batchState={phase:'review'};
        else host.metadataImport={digest:'new'};
      }
      answer(scenario!=='cancel');await pending;
      assert.equal(writes,scenario==='accept'?1:0,name+' '+scenario);
      assert.equal(cleared,scenario==='accept'&&!name.includes('Batch')?1:0,name+' clear '+scenario);
    }
  }
});

test('single import requires exact acknowledgement and prevents blind retry after uncertain IPC', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const extract = name => {
    const start = source.indexOf('  async '+name+'(): Promise<void> {');
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n  }', start)+4).replace('(): Promise<void>', '()');
  };
  for (const scenario of ['lost','zero','wrong','string','accepted','refresh-failed']) {
    let writes=0, refreshes=0, answer=true;
    const api={importArtworkMetadata:async()=>{
      writes++;
      if(scenario==='lost') throw Error('IPC disconnected');
      if(scenario==='zero') return 0;
      if(scenario==='wrong') return 2;
      if(scenario==='string') return '1';
      return 1;
    }};
    const handlers=new Function('confirmed','api','return ({'+extract('confirmMetadataImport')+','+extract('acknowledgeMetadataImport')+'})')(()=>Promise.resolve(answer),api);
    const host={busy:false,initialized:true,section:'settings',settingsTab:'export',batchState:null,metadataImportUnknown:false,
      metadataImport:{digest:'synthetic',artworks:[{}]},metadataSource:'source',metadataImported:null,tr:x=>x,
      clearMetadataImport(){this.metadataImport=null;this.metadataSource=null;this.metadataImported=null;},
      refresh:async()=>{refreshes++;if(scenario==='refresh-failed')throw Error('refresh failed');},
      error:e=>String(e),change:{detectChanges(){}}};
    await handlers.confirmMetadataImport.call(host);
    const accepted=['accepted','refresh-failed'].includes(scenario);
    assert.equal(host.metadataImportUnknown,!accepted,scenario);
    assert.equal(host.metadataImported,accepted?1:null,scenario);
    assert.equal(refreshes,1,scenario);
    assert.equal(host.busy,false);
    if(scenario==='refresh-failed') assert.match(host.errorMessage,/refresh failed/);
    if(!accepted){
      host.metadataImport={digest:'new',artworks:[{}]};host.metadataSource='new';
      await handlers.confirmMetadataImport.call(host);
      assert.equal(writes,1,scenario+' no retry');
      answer=false;await handlers.acknowledgeMetadataImport.call(host);
      assert.equal(host.metadataImportUnknown,true);
      answer=true;await handlers.acknowledgeMetadataImport.call(host);
      assert.equal(host.metadataImportUnknown,false);
      assert.equal(writes,1,scenario+' acknowledgement never writes');
    }
  }
  const html = readFileSync(new URL('../src/app/app.component.html',import.meta.url),'utf8');
  assert.ok(html.includes('!batchState && !metadataImportUnknown'));
  assert.ok(html.includes('(click)="acknowledgeMetadataImport()"'));
  assert.ok(html.includes('busy || !!batchState || metadataImportUnknown'));
});

test('uncertain single import acknowledgement is exclusive until the native dialog settles', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  async acknowledgeMetadataImport(): Promise<void> {');
  assert.ok(start >= 0);
  const code = source.slice(start, source.indexOf('\n  }', start)+4).replace('(): Promise<void>', '()');
  for (const scenario of ['accept','cancel','navigation','uninitialized','dialog-error']) {
    const dialogs=[];
    const confirmed=()=>new Promise((resolve,reject)=>dialogs.push({resolve,reject}));
    const handler=new Function('confirmed','return ({'+code+'})')(confirmed).acknowledgeMetadataImport;
    const host={busy:false,initialized:true,section:'settings',metadataImportUnknown:true,tr:x=>x,change:{detectChanges(){}}};
    const pending=handler.call(host);
    const duplicate=handler.call(host);
    assert.equal(dialogs.length,1,scenario+' one outstanding dialog');
    assert.equal(host.busy,true,scenario+' blocks import while dialog is outstanding');
    assert.equal(host.metadataImportUnknown,true,scenario+' no premature acknowledgement');
    await duplicate;
    if(scenario==='navigation') host.section='artworks';
    if(scenario==='uninitialized') host.initialized=false;
    if(scenario==='dialog-error'){
      dialogs[0].reject(Error('dialog failed'));
      await assert.rejects(pending,/dialog failed/);
    } else {
      dialogs[0].resolve(scenario!=='cancel');
      await pending;
    }
    assert.equal(host.busy,false,scenario+' lock released');
    assert.equal(host.metadataImportUnknown,scenario!=='accept',scenario+' exact acknowledgement');
    host.section='settings';host.initialized=true;
    // A later uncertain result needs a fresh dialog, never the older answer.
    host.metadataImportUnknown=true;
    const fresh=handler.call(host);
    assert.equal(dialogs.length,2,scenario+' fresh acknowledgement');
    dialogs[1].resolve(false);await fresh;
    assert.equal(host.metadataImportUnknown,true,scenario+' later uncertainty retained');
    assert.equal(host.busy,false);
  }
});

test('restore owns the archive lock across native consent and replacement', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  async restoreSelectedBackup(): Promise<void> {');
  assert.ok(start >= 0);
  const code = source.slice(start, source.indexOf('\n  }', start)+4).replace('(): Promise<void>', '()');
  for (const scenario of ['accept','cancel','navigation','tab','candidate','batch','unknown','uninitialized','dialog-error','restore-error']) {
    const dialogs=[], writes=[];
    const confirmed=()=>new Promise((resolve,reject)=>dialogs.push({resolve,reject}));
    let finish;
    const api={restoreBackup:directory=>{
      writes.push(directory);
      if(scenario==='restore-error') throw Error('restore failed');
      return new Promise(resolve=>{finish=resolve;});
    }};
    const handler=new Function('confirmed','api','return ({'+code+'})')(confirmed,api).restoreSelectedBackup;
    const host={busy:false,initialized:true,section:'settings',settingsTab:'backup',batchState:null,
      metadataImportUnknown:false,metadataImport:{digest:'synthetic'},metadataSource:'synthetic',
      restoreCandidate:{directory:'/synthetic'},error:e=>String(e),change:{detectChanges(){}},
      clearMetadataImport(){this.metadataImport=null;this.metadataSource=null;},
      closeGallery(){},refresh:async()=>{},loadAllocationPlan:async()=>{},loadSchedule:async()=>{}};
    const pending=handler.call(host);
    const duplicate=handler.call(host);
    assert.equal(dialogs.length,1,scenario+' exclusive dialog');
    assert.equal(host.busy,true,scenario+' lock during consent');
    assert.equal(writes.length,0,scenario+' no premature restore');
    await duplicate;
    if(scenario==='navigation') host.section='artworks';
    if(scenario==='tab') host.settingsTab='profile';
    if(scenario==='candidate') host.restoreCandidate={directory:'/different'};
    if(scenario==='batch') host.batchState={phase:'review'};
    if(scenario==='unknown') host.metadataImportUnknown=true;
    if(scenario==='uninitialized') host.initialized=false;
    if(scenario==='dialog-error') dialogs[0].reject(Error('dialog failed'));
    else dialogs[0].resolve(scenario!=='cancel');
    if(scenario==='accept'){
      await Promise.resolve();
      assert.equal(host.busy,true,'lock during native restore');
      assert.deepEqual(writes,['/synthetic']);
      finish({previousArchive:'/previous'});
    }
    await pending;
    assert.equal(host.busy,false,scenario+' lock released');
    assert.equal(writes.length,['accept','restore-error'].includes(scenario)?1:0,scenario+' writes');
    if(scenario==='accept') assert.equal(host.restoreCandidate,null);
    else assert.ok(host.restoreCandidate,scenario+' candidate retained');
    if(scenario==='dialog-error'||scenario==='restore-error') assert.match(host.errorMessage,/failed/);
    if(!['accept','restore-error'].includes(scenario)) assert.equal(host.metadataSource,'synthetic',scenario+' preview retained');
  }
});

test('single import holds the archive lock from native consent through readback', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  async confirmMetadataImport(): Promise<void> {');
  assert.ok(start >= 0);
  const code = source.slice(start, source.indexOf('\n  }', start)+4).replace('(): Promise<void>', '()');
  for (const scenario of ['accept','cancel','section','tab','preview','source','digest','count','batch','unknown','uninitialized','busy-entry','wrong-tab-entry','lost','bad-count']) {
    const dialogs=[], writes=[];
    let finishWrite, finishRefresh, refreshes=0, clears=0;
    const confirmed=()=>new Promise(resolve=>dialogs.push(resolve));
    const api={importArtworkMetadata:(...args)=>{
      writes.push(args);
      return new Promise((resolve,reject)=>{finishWrite=()=>scenario==='lost'?reject(Error('lost')):resolve(scenario==='bad-count'?2:1);});
    }};
    const handler=new Function('confirmed','api','return ({'+code+'})')(confirmed,api).confirmMetadataImport;
    const host={busy:scenario==='busy-entry',initialized:true,section:'settings',settingsTab:scenario==='wrong-tab-entry'?'archive':'export',
      batchState:null,metadataImportUnknown:false,metadataImported:null,metadataImport:{digest:'pinned',artworks:[{}]},metadataSource:'synthetic',
      tr:x=>x,error:String,change:{detectChanges(){}},
      clearMetadataImport(){clears++;this.metadataImport=null;this.metadataSource=null;this.metadataImported=null;},
      refresh:()=>{refreshes++;return new Promise(resolve=>{finishRefresh=resolve;});}};
    const pending=handler.call(host);
    const duplicate=handler.call(host);
    const blocked=['busy-entry','wrong-tab-entry'].includes(scenario);
    assert.equal(dialogs.length,blocked?0:1,scenario+' exclusive dialog');
    assert.equal(host.busy,scenario!=='wrong-tab-entry',scenario+' consent lock');
    assert.equal(writes.length,0);
    assert.equal(clears,0);
    await duplicate;
    if(scenario==='section') host.section='artworks';
    if(scenario==='tab') host.settingsTab='profile';
    if(scenario==='preview') host.metadataImport={...host.metadataImport};
    if(scenario==='source') host.metadataSource='different';
    if(scenario==='digest') host.metadataImport.digest='different';
    if(scenario==='count') host.metadataImport.artworks.push({});
    if(scenario==='batch') host.batchState={phase:'review'};
    if(scenario==='unknown') host.metadataImportUnknown=true;
    if(scenario==='uninitialized') host.initialized=false;
    const dispatch=['accept','lost','bad-count'].includes(scenario);
    if(!blocked) dialogs[0](scenario!=='cancel');
    if(dispatch){
      await Promise.resolve();
      assert.deepEqual(writes,[['synthetic','pinned']],scenario+' pinned native arguments');
      assert.equal(host.busy,true);
      assert.equal(clears,1);
      await handler.call(host);
      finishWrite();
      await Promise.resolve();
      assert.equal(host.busy,true,scenario+' lock during refresh');
      assert.equal(refreshes,1);
      await handler.call(host);
      finishRefresh();
    }
    await pending;
    assert.equal(host.busy,scenario==='busy-entry',scenario+' released own lock');
    assert.equal(writes.length,dispatch?1:0,scenario+' no duplicate write');
    assert.equal(refreshes,dispatch?1:0);
    assert.equal(clears,dispatch?1:0,scenario+' preserve uncommitted preview');
    assert.equal(host.metadataImported,scenario==='accept'?1:null);
    assert.equal(host.metadataImportUnknown,['lost','bad-count','unknown'].includes(scenario));
  }
});


test('batch consent exclusively pins the visible and session package through readback', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const start = source.indexOf('  async confirmReviewedBatch(): Promise<void> {');
  assert.ok(start >= 0);
  const code = source.slice(start,source.indexOf('\n  }',start)+4).replace('(): Promise<void>','()');
  for(const scenario of ['accept','cancel','section','tab','state','preview','digest','count','manifest','index','entry','session-drift','candidate-drift','session-busy','uninitialized','unknown','busy-entry','wrong-tab-entry','mismatch-entry','dialog-error','lost','refresh-error']){
    const digest='a'.repeat(64), manifest='b'.repeat(64);
    const state={phase:'confirm',manifest,next:0,imported:0,packages:[{sha256:digest,artworks:1}]};
    const preview={digest,artworks:[{}]};
    let active=structuredClone(state), candidate=structuredClone(preview), sessionBusy=false;
    const dialogs=[];
    let writes=0,refreshes=0,syncs=0,finishWrite,finishRefresh;
    const session={
      get busy(){return sessionBusy;},get state(){return structuredClone(active);},get preview(){return structuredClone(candidate);},
      commitReviewed(){writes++;sessionBusy=true;return new Promise(resolve=>{finishWrite=()=>{
        active={...active,phase:scenario==='lost'?'unknown':'complete',next:scenario==='lost'?0:1,imported:scenario==='lost'?0:1};
        candidate=null;sessionBusy=false;resolve();
      };});}
    };
    const host={busy:scenario==='busy-entry',initialized:true,section:'settings',settingsTab:scenario==='wrong-tab-entry'?'archive':'export',
      metadataImportUnknown:false,batchState:state,batchPreview:preview,batchSession:session,batchError:'previous',tr:x=>x,change:{detectChanges(){}},
      syncBatch(){syncs++;this.batchState=session.state;this.batchPreview=session.preview;},
      refresh(){refreshes++;return new Promise((resolve,reject)=>{finishRefresh=()=>scenario==='refresh-error'?reject(Error('refresh')):resolve();});}
    };
    if(scenario==='mismatch-entry') candidate.digest='different';
    const confirmed=()=>new Promise((resolve,reject)=>dialogs.push({resolve,reject}));
    const handler=new Function('confirmed','return ({'+code+'})')(confirmed).confirmReviewedBatch;
    const pending=handler.call(host), duplicate=handler.call(host);
    const blocked=['busy-entry','wrong-tab-entry','mismatch-entry'].includes(scenario);
    assert.equal(dialogs.length,blocked?0:1,scenario+' exclusive dialog');
    assert.equal(host.busy,!blocked||scenario==='busy-entry',scenario+' consent lock');
    assert.equal(writes,0);await duplicate;
    if(scenario==='section')host.section='artworks';
    if(scenario==='tab')host.settingsTab='backup';
    if(scenario==='state')host.batchState=structuredClone(state);
    if(scenario==='preview')host.batchPreview=structuredClone(preview);
    if(scenario==='digest')preview.digest='different';
    if(scenario==='count')preview.artworks.push({});
    if(scenario==='manifest')state.manifest='different';
    if(scenario==='index')state.next=1;
    if(scenario==='entry')state.packages[0].sha256='different';
    if(scenario==='session-drift')active.manifest='different';
    if(scenario==='candidate-drift')candidate.digest='different';
    if(scenario==='session-busy')sessionBusy=true;
    if(scenario==='uninitialized')host.initialized=false;
    if(scenario==='unknown')host.metadataImportUnknown=true;
    if(!blocked){
      if(scenario==='dialog-error')dialogs[0].reject(Error('dialog'));
      else dialogs[0].resolve(scenario!=='cancel');
    }
    const dispatch=['accept','lost','refresh-error'].includes(scenario);
    if(dispatch){
      await Promise.resolve();
      assert.equal(writes,1,scenario+' one commit');
      assert.equal(host.busy,true);
      await handler.call(host);
      finishWrite();
      await Promise.resolve();
      assert.equal(host.busy,true,scenario+' lock during readback');
      assert.equal(refreshes,1);
      assert.equal(syncs,1);
      await handler.call(host);
      finishRefresh();
    }
    await pending;
    assert.equal(host.busy,scenario==='busy-entry',scenario+' release own lock');
    assert.equal(writes,dispatch?1:0,scenario+' no repeat');
    assert.equal(refreshes,dispatch?1:0);
    assert.equal(syncs,dispatch?1:0);
    if(dispatch){
      assert.equal(host.batchState.phase,scenario==='lost'?'unknown':'complete');
      assert.equal(host.batchState.imported,scenario==='lost'?0:1);
      assert.equal(host.batchPreview,null);
    }else if(scenario!=='state') assert.equal(host.batchState,state);
    if(['dialog-error','refresh-error'].includes(scenario))assert.match(host.batchError,/non riuscita/);
  }
});

test('batch unknown acknowledgement cannot reset another session or bypass native consent', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const start=source.indexOf('  async resetBatchImport(): Promise<void> {');
  assert.ok(start>=0);
  const code=source.slice(start,source.indexOf('\n  }',start)+4).replace('(): Promise<void>','()');
  for(const scenario of ['accept','cancel','section','tab','state','manifest','index','phase','live-drift','session-busy','uninitialized','unknown','busy-entry','wrong-tab-entry','dialog-error','complete','stopped']){
    const state={phase:['complete','stopped'].includes(scenario)?scenario:'unknown',manifest:'m',next:0,imported:0,packages:[{sha256:'a',artworks:1}]};
    let active=structuredClone(state),sessionBusy=false,syncs=0;
    const dialogs=[],resets=[];
    const session={get state(){return structuredClone(active);},get busy(){return sessionBusy;},reset(ack){resets.push(ack);active=null;}};
    const host={busy:scenario==='busy-entry',initialized:true,section:'settings',settingsTab:scenario==='wrong-tab-entry'?'backup':'export',metadataImportUnknown:false,
      batchState:state,batchSession:session,batchError:'previous',tr:x=>x,change:{detectChanges(){}},syncBatch(){syncs++;this.batchState=session.state;}};
    const confirmed=()=>new Promise((resolve,reject)=>dialogs.push({resolve,reject}));
    const handler=new Function('confirmed','return ({'+code+'})')(confirmed).resetBatchImport;
    const pending=handler.call(host),duplicate=handler.call(host);
    const immediate=['complete','stopped'].includes(scenario),blocked=['busy-entry','wrong-tab-entry'].includes(scenario);
    assert.equal(dialogs.length,immediate||blocked?0:1,scenario+' one acknowledgement');
    assert.equal(host.busy,!immediate&&!blocked||scenario==='busy-entry',scenario+' consent lock');
    await duplicate;
    if(scenario==='section')host.section='artworks';
    if(scenario==='tab')host.settingsTab='backup';
    if(scenario==='state')host.batchState=structuredClone(state);
    if(scenario==='manifest')state.manifest='different';
    if(scenario==='index')state.next=1;
    if(scenario==='phase')state.phase='complete';
    if(scenario==='live-drift')active.manifest='different';
    if(scenario==='session-busy')sessionBusy=true;
    if(scenario==='uninitialized')host.initialized=false;
    if(scenario==='unknown')host.metadataImportUnknown=true;
    if(!immediate&&!blocked){
      assert.equal(resets.length,0);
      if(scenario==='dialog-error')dialogs[0].reject(Error('dialog'));
      else dialogs[0].resolve(scenario!=='cancel');
    }
    await pending;
    assert.deepEqual(resets,immediate?[false]:scenario==='accept'?[true]:[],scenario+' reset only after valid consent');
    assert.equal(syncs,immediate||scenario==='accept'?1:0);
    assert.equal(host.busy,scenario==='busy-entry');
    if(immediate||scenario==='accept')assert.equal(host.batchState,null);
    else assert.ok(host.batchState);
    if(scenario==='dialog-error')assert.match(host.batchError,/non riuscita/);
  }
});
