import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/app/app.component.html', import.meta.url), 'utf8');
const options = {artworks:{title:'Works',filename:'artworks',success:'Works saved'},sales:{title:'Sales',filename:'sales',success:'Sales saved'}};
function extract(start, end, signature, replacement, names = [], values = []) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  const method = source.slice(a,b).trim().replace(signature,replacement);
  return new Function(...names, 'return ({'+method+'})')( ...values);
}
function deferred() {
  let resolve,reject;
  const promise = new Promise((a,b)=>{resolve=a;reject=b;});
  return {promise,resolve,reject};
}
function context() {
  return {busy:false,initialized:true,section:'settings',settingsTab:'export',csvExportContext:0,
    errorMessage:'previous error',notice:'previous notice',tr:x=>x,error:String,
    change:{detectChanges(){}},clearMetadataImport(){},loadMcpSetup(){},
    async run(fn,success){if(this.busy)return false;this.busy=true;try{await fn();this.notice=success;return true;}finally{this.busy=false;}}};
}
test('CSV export invalidates the consent context through both tab and section navigation',()=>{
  assert.ok(html.includes('(click)="selectSettingsTab(item.id)"'));
  const tab=extract('  selectSettingsTab(', '\n  goToSettings(', '(tab: SettingsTab): void','(tab)').selectSettingsTab;
  const nav=extract('  navigate(section:', '\n  private guideDismissed', '(section: Section): void','(section)').navigate;
  const ctx=context();
  tab.call(ctx,'export');assert.equal(ctx.csvExportContext,0);
  tab.call(ctx,'backup');tab.call(ctx,'export');assert.equal(ctx.csvExportContext,2);
  nav.call(ctx,'artworks');nav.call(ctx,'settings');assert.equal(ctx.csvExportContext,4);
});
for (const scenario of ['normal','sales','cancel','blank','array','picker-error','double-export','wrong-section','wrong-tab','not-initialized','already-busy','invalid-kind','leave-tab','leave-section','leave-and-return','stale-picker-error','write-error','write-in-flight','leave-during-write','stale-write-error']) {
  test('CSV save dialog: '+scenario, async()=>{
    const ctx=context(),picker=deferred(),write=deferred(),picks=[],writes=[];
    if(scenario==='wrong-section')ctx.section='artworks';
    if(scenario==='wrong-tab')ctx.settingsTab='backup';
    if(scenario==='not-initialized')ctx.initialized=false;
    if(scenario==='already-busy')ctx.busy=true;
    const delayed=['write-in-flight','leave-during-write','stale-write-error'].includes(scenario);
    const api={async exportLedgerCsv(kind,dest){
      writes.push([kind,dest]);
      if(scenario==='write-error')throw Error('write failed');
      if(delayed)return write.promise;
      return dest;
    }};
    const save=arg=>{picks.push(arg);return picker.promise;};
    const run=extract('  async exportLedger(kind:', '\n  async chooseRestoreFolder()', '(kind: CsvRegisterKind): Promise<void>','(kind)',
      ['save','api','today','csvRegisterOptions'],[save,api,()=> '2026-12-01',options]).exportLedger;
    const kind=scenario==='sales'?'sales':scenario==='invalid-kind'?'toString':'artworks';
    const pending=run.call(ctx,kind);
    const blocked=['wrong-section','wrong-tab','not-initialized','already-busy','invalid-kind'].includes(scenario);
    if(blocked){picker.resolve('/tmp/export.csv');await pending;assert.equal(picks.length,0);assert.deepEqual(writes,[]);assert.equal(ctx.busy,scenario==='already-busy');return;}
    const locked=ctx.busy;
    let duplicate;
    if(scenario==='double-export')duplicate=run.call(ctx,'sales');
    if(scenario==='leave-tab'||scenario==='stale-picker-error')ctx.settingsTab='backup';
    if(scenario==='leave-section')ctx.section='artworks';
    if(scenario==='leave-and-return')ctx.csvExportContext+=2;
    if(scenario==='picker-error'||scenario==='stale-picker-error')picker.reject(Error('picker failed'));
    else picker.resolve(scenario==='cancel'?null:scenario==='blank'?'   ':scenario==='array'?['/tmp/export.csv']:'/tmp/export.csv');
    if(delayed){
      await Promise.resolve();await Promise.resolve();
      const during=ctx.busy;
      const second=run.call(ctx,'sales');
      if(scenario==='leave-during-write'||scenario==='stale-write-error'){ctx.csvExportContext++;ctx.notice='other view';ctx.errorMessage='other error';}
      if(scenario==='stale-write-error')write.reject(Error('write failed'));else write.resolve('/tmp/export.csv');
      await second;assert.equal(during,true);
    }
    await pending;if(duplicate)await duplicate;
    assert.equal(locked,true,'exclusive before native dialog resolves');
    assert.equal(picks.length,1);
    assert.equal(picks[0].defaultPath,'ReperticaStudio-'+kind+'-2026-12-01.csv');
    assert.equal(ctx.busy,false);
    const accepted=['normal','sales','double-export','write-error','write-in-flight','leave-during-write','stale-write-error'].includes(scenario);
    assert.deepEqual(writes,accepted?[[kind,'/tmp/export.csv']]:[]);
    if(['normal','sales','double-export','write-in-flight'].includes(scenario)){
      assert.equal(ctx.notice,options[kind].success);assert.equal(ctx.errorMessage,'');
    }else if(scenario==='write-error'){assert.equal(ctx.notice,'');assert.equal(ctx.errorMessage,'Error: write failed');}
    else if(scenario==='picker-error'){assert.equal(ctx.notice,'previous notice');assert.equal(ctx.errorMessage,'Error: picker failed');}
    else if(['leave-during-write','stale-write-error'].includes(scenario)){assert.equal(ctx.notice,'other view');assert.equal(ctx.errorMessage,'other error');}
    else {assert.equal(ctx.notice,'previous notice');assert.equal(ctx.errorMessage,'previous error');}
  });
}
