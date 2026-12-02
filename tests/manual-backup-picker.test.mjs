import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
function handler(name, end, open, api) {
  const start = source.indexOf('  async ' + name + '()');
  const stop = source.indexOf(end, start);
  assert.ok(start >= 0 && stop > start);
  const method = source.slice(start, stop).replace('(): Promise<void>', '()').trim();
  return new Function('open', 'api', 'return ({' + method + '}).' + name)(open, api);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
function context() {
  return {busy:false, initialized:true, section:'settings', settingsTab:'backup',
    csvExportContext:0, backupDestination:'/old', errorMessage:'previous', lastBackup:{directory:'/old/previous'},
    tr:x=>x,error:String,change:{detectChanges() {}},
    async run(action) {
      if (this.busy) return false;
      this.busy = true;
      try {await action(); return true;}
      finally {this.busy = false;}
    }};
}
for (const scenario of ['normal','cancel','blank','array','picker-error','double-picker','backup-during-picker','leave-tab','leave-section','uninitialized-late','changed-destination','stale-error','leave-return','leave-return-error','already-busy','not-initialized','wrong-tab']) {
  test('manual backup destination: ' + scenario, async () => {
    const ctx = context(), picker = deferred();
    if (scenario === 'already-busy') ctx.busy = true;
    if (scenario === 'not-initialized') ctx.initialized = false;
    if (scenario === 'wrong-tab') ctx.settingsTab = 'export';
    let picks = 0;
    const writes = [], previousReceipt = ctx.lastBackup;
    const api = {async createBackup(path) {writes.push(path); return {directory:path+'/new'};}};
    const choose = handler('chooseBackupDestination','\n  async makeBackup()',()=>{picks++;return picker.promise;},api);
    const make = handler('makeBackup','\n  private readonly batchSession',null,api);
    const pending = choose.call(ctx);
    if (['already-busy','not-initialized','wrong-tab'].includes(scenario)) {
      // Resolve even on a regression so the harness never hangs.
      picker.resolve('/new');
      await pending;
      assert.equal(picks,0);
      assert.equal(ctx.busy,scenario === 'already-busy');
      assert.equal(ctx.backupDestination,'/old');
      return;
    }
    const locked = ctx.busy;
    if (scenario === 'double-picker') {
      const duplicate = choose.call(ctx);
      picker.resolve('/new');
      await duplicate;
    }
    if (scenario === 'backup-during-picker') await make.call(ctx);
    if (scenario === 'leave-tab' || scenario === 'stale-error') ctx.settingsTab = 'export';
    if (scenario === 'leave-section') ctx.section = 'artworks';
    if (scenario === 'uninitialized-late') ctx.initialized = false;
    if (scenario === 'changed-destination') ctx.backupDestination = '/other';
    if (scenario === 'leave-return' || scenario === 'leave-return-error') {
      ctx.settingsTab = 'export'; ctx.csvExportContext++;
      ctx.settingsTab = 'backup'; ctx.csvExportContext++;
    }
    if (scenario === 'picker-error' || scenario === 'stale-error' || scenario === 'leave-return-error') picker.reject(new Error('picker failed'));
    else picker.resolve(scenario === 'cancel' ? null : scenario === 'blank' ? '  ' : scenario === 'array' ? ['/new'] : '/new');
    await pending;
    assert.equal(locked,true,'lock during native picker');
    assert.equal(picks,1);
    assert.deepEqual(writes,[]);
    assert.equal(ctx.busy,false);
    assert.equal(ctx.lastBackup,previousReceipt,'previous verified receipt stays independent');
    const accepted = ['normal','double-picker','backup-during-picker'].includes(scenario);
    assert.equal(ctx.backupDestination,accepted?'/new':scenario==='changed-destination'?'/other':'/old');
    assert.equal(ctx.errorMessage,accepted?'':scenario==='picker-error'?'Error: picker failed':'previous');
  });
}
for (const scenario of ['normal','busy','uninitialized','wrong-tab','wrong-section','blank']) {
  test('manual backup creation: ' + scenario, async () => {
    const ctx = context(), writes = [];
    if (scenario === 'busy') ctx.busy = true;
    if (scenario === 'uninitialized') ctx.initialized = false;
    if (scenario === 'wrong-tab') ctx.settingsTab = 'export';
    if (scenario === 'wrong-section') ctx.section = 'artworks';
    if (scenario === 'blank') ctx.backupDestination = '  ';
    const api = {async createBackup(path) {writes.push(path);return {directory:path+'/new'};}};
    await handler('makeBackup','\n  private readonly batchSession',null,api).call(ctx);
    assert.deepEqual(writes,scenario==='normal'?['/old']:[]);
    assert.equal(ctx.lastBackup.directory,scenario==='normal'?'/old/new':'/old/previous');
  });
}
