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
