import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const extract = name => {
  const start = source.indexOf('  async ' + name + '(');
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4)
    .replace('(event: Event): Promise<void>', '(event)')
    .replace('(): Promise<void>', '()')
    .replace('event.target as HTMLInputElement', 'event.target')
    .replace("(phase: 'review' | 'confirm')", '(phase)');
};
const clone = value => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve;
  const promise = new Promise(ok => { resolve = ok; });
  return {promise, resolve};
};
const navigateAwayAndBack = host => {
  host.settingsTab = 'profile'; host.csvExportContext++;
  host.settingsTab = 'export'; host.csvExportContext++;
};
const make = (name, stage) => {
  const wait = deferred(), calls = [];
  const preview = {digest:'a', artworks:[{}]};
  const state = {phase:stage, manifest:'m', next:0, imported:0, packages:[{sha256:'a',artworks:1}]};
  const session = {
    busy:false, state:stage ? clone(state) : null,
    preview:stage === 'confirm' ? clone(preview) : null,
    async start() { calls.push('start'); await wait.promise; this.state = {...state,phase:'review'}; },
    async reviewNext() { calls.push('review'); await wait.promise; this.state.phase='confirm'; this.preview=preview; },
    discardReviewed() { calls.push('discard'); this.state.phase='review'; this.preview=null; },
    async commitReviewed() { calls.push('commit'); },
    stop() { calls.push('stop'); this.state.phase='stopped'; },
    reset() { calls.push('reset'); this.state=null; }
  };
  const host = {
    initialized:true, busy:false, section:'settings', settingsTab:'export', csvExportContext:4,
    batchState:stage ? state : null, batchPreview:stage === 'confirm' ? preview : null,
    batchSession:session, metadataImport:name==='confirmMetadataImport' ? preview : null,
    metadataSource:name==='confirmMetadataImport' ? 'source' : null,
    metadataImportUnknown:name==='acknowledgeMetadataImport', tr:x=>x, change:{detectChanges(){}},
    clearMetadataImport(){this.metadataImport=null;this.metadataSource=null;},
    showMetadataImportError(){calls.push('error');},
    async batchAction(f){this.busy=true;try{await f();}finally{this.syncBatch();this.busy=false;}},
    syncBatch(){this.batchState=session.state;this.batchPreview=session.preview;},
    async refresh(){calls.push('refresh');}
  };
  const api = {
    async previewArtworkMetadata(){calls.push('preview');return preview;},
    async importArtworkMetadata(){calls.push('import');return 1;}
  };
  const open = () => {calls.push('open');return Promise.resolve('/synthetic');};
  const confirmed = () => {calls.push('confirm');return wait.promise;};
  const readImportFile = () => {calls.push('read');return wait.promise;};
  const method = new Function('api','open','confirmed','readImportFile','return ({'+extract(name)+'})')(api,open,confirmed,readImportFile)[name];
  const pending = method.call(host,{target:{files:[{}],value:'chosen'}});
  return {host,session,calls,wait,pending};
};
for (const stale of [false,true]) {
  const label = stale ? 'ABA navigation' : 'unchanged context';
  test('single file read: '+label,async()=>{
    const f=make('chooseMetadataImport',null);
    assert.deepEqual(f.calls,['read']);
    if(stale)navigateAwayAndBack(f.host);
    f.wait.resolve('synthetic source');await f.pending;
    assert.deepEqual(f.calls,stale?['read']:['read','preview']);
    assert.equal(Boolean(f.host.metadataImport),!stale);
    assert.equal(f.host.busy,false);
  });
  test('batch preflight: '+label,async()=>{
    const f=make('chooseBatchFolder',null);
    await Promise.resolve();
    assert.deepEqual(f.calls,['open','start']);
    if(stale)navigateAwayAndBack(f.host);
    f.wait.resolve();await f.pending;
    assert.deepEqual(f.calls,stale?['open','start','stop','reset']:['open','start']);
    assert.equal(f.session.state?.phase,stale?undefined:'review');
    assert.equal(f.host.busy,false);
  });
  test('batch review: '+label,async()=>{
    const f=make('reviewNextBatch','review');
    assert.deepEqual(f.calls,['review']);
    if(stale)navigateAwayAndBack(f.host);
    f.wait.resolve();await f.pending;
    assert.deepEqual(f.calls,stale?['review','discard']:['review']);
    assert.equal(f.session.state.phase,stale?'review':'confirm');
    assert.equal(f.session.state.imported,0);
    assert.equal(f.host.busy,false);
  });
  for (const [name,phase,expected] of [
    ['confirmReviewedBatch','confirm',['confirm','commit','refresh']],
    ['resetBatchImport','unknown',['confirm','reset']],
    ['confirmMetadataImport',null,['confirm','import','refresh']],
    ['acknowledgeMetadataImport',null,['confirm']]
  ]) {
    test(name+': '+label,async()=>{
      const f=make(name,phase);
      assert.deepEqual(f.calls,['confirm']);
      assert.equal(f.host.busy,true);
      if(stale)navigateAwayAndBack(f.host);
      f.wait.resolve(true);await f.pending;
      assert.deepEqual(f.calls,stale?['confirm']:expected);
      if(name==='acknowledgeMetadataImport')assert.equal(f.host.metadataImportUnknown,stale);
      if(name==='confirmMetadataImport')assert.equal(Boolean(f.host.metadataImport),stale);
      assert.equal(f.host.busy,false);
    });
  }
}

/** Native writes are synthetic; the real host handlers must not reuse stale archive data. */
for (const kind of ['single','batch']) {
  for (const outcome of ['confirmed','lost','wrong-count']) {
    for (const readback of ['ok','reported-error','rejected']) {
      test(kind+' '+outcome+' readback '+readback,async()=>{
        const calls=[];
        const digest='a'.repeat(64), manifest='b'.repeat(64);
        const preview={digest,artworks:[{}]};
        const state={phase:'confirm',manifest,next:0,imported:0,packages:[{sha256:digest,artworks:1},{sha256:'c'.repeat(64),artworks:1}]};
        const session={
          state:kind==='batch'?clone(state):null,
          preview:kind==='batch'?clone(preview):null,
          busy:false,
          async commitReviewed(){
            calls.push('write');
            this.preview=null;
            this.state={...state,phase:outcome==='confirmed'?'review':'unknown',next:outcome==='confirmed'?1:0,imported:outcome==='confirmed'?1:0};
          },
          reset(){calls.push('reset');},
          async reviewNext(){calls.push('review');}
        };
        const host={
          initialized:true,busy:false,section:'settings',settingsTab:'export',csvExportContext:4,
          batchState:kind==='batch'?state:null,batchPreview:kind==='batch'?preview:null,batchSession:session,
          metadataImport:kind==='single'?preview:null,metadataSource:kind==='single'?'synthetic':null,
          metadataImported:null,metadataImportUnknown:false,errorMessage:'unrelated old error',archiveRecoveryError:'',
          notice:'old notice',tr:x=>x,error:e=>e instanceof Error?e.message:String(e),
          change:{detectChanges(){}},
          clearMetadataImport(){this.metadataImport=null;this.metadataSource=null;this.metadataImported=null;},
          syncBatch(){this.batchState=session.state;this.batchPreview=session.preview;},
          async refresh(){
            assert.equal(this.busy,true);
            calls.push('readback');
            if(readback==='reported-error')this.errorMessage='readback failed';
            if(readback==='rejected')throw Error('readback failed');
          }
        };
        const api={async importArtworkMetadata(source,digestArg){
          assert.equal(source,'synthetic');assert.equal(digestArg,digest);
          calls.push('write');
          if(outcome==='lost')throw Error('lost IPC');
          return outcome==='confirmed'?1:2;
        }};
        const confirmed=async()=>{calls.push('consent');return true;};
        const names=['confirmMetadataImport','confirmReviewedBatch','acknowledgeMetadataImport','resetBatchImport','reviewNextBatch'];
        const methods=new Function('api','confirmed','return ({'+names.map(extract).join(',')+'})')(api,confirmed);
        const method=kind==='single'?'confirmMetadataImport':'confirmReviewedBatch';
        await methods[method].call(host);
        assert.deepEqual(calls,['consent','write','readback']);
        assert.equal(host.busy,false);
        const known=outcome==='confirmed';
        if(kind==='single'){
          assert.equal(host.metadataImported,known?1:null);
          assert.equal(host.metadataImportUnknown,!known);
        }else{
          assert.equal(host.batchState.phase,known?'review':'unknown');
          assert.equal(host.batchState.imported,known?1:0);
          assert.equal(host.batchPreview,null);
        }
        if(readback==='ok'){
          assert.equal(host.initialized,true);
          assert.equal(host.archiveRecoveryError,'');
          assert.equal(host.errorMessage,'');
        }else{
          assert.equal(host.initialized,false);
          assert.match(host.archiveRecoveryError,/Riavvia Repertica Studio/);
          assert.match(host.archiveRecoveryError,/readback failed/);
          assert.equal(host.errorMessage,host.archiveRecoveryError);
          assert.equal(host.notice,'');
          // Neither retry nor acknowledgement nor next-package review may escape the lock.
          for(const name of names)await methods[name].call(host);
          assert.deepEqual(calls,['consent','write','readback']);
        }
      });
    }
  }
}
