import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
function handler(name, end, open, api, confirmed) {
  const start = source.indexOf('  async ' + name + '()');
  const stop = source.indexOf(end, start);
  assert.ok(start >= 0 && stop > start);
  const method = source.slice(start, stop).replace('(): Promise<void>', '()').trim();
  return new Function('open', 'api', 'confirmed', 'return ({' + method + '}).' + name)(open, api, confirmed);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
for (const scenario of ['cancel', 'picker-error', 'inspect-error', 'success', 'double-picker', 'restore-during-picker', 'restore-during-inspect', 'already-busy', 'not-initialized']) {
  test('restore folder lock: ' + scenario, async () => {
    const picker = deferred(), inspection = deferred();
    const original = {directory:'backup-old',verified:true}, candidate = {directory:'backup-new',verified:true};
    const ctx = {busy:scenario === 'already-busy', initialized:scenario !== 'not-initialized',
      section:'settings',settingsTab:'backup',batchState:null,metadataImportUnknown:false,tr:x=>x,
      restoreCandidate:original, errorMessage:'old error', error:String, change:{detectChanges() {}}};
    let picks = 0, prompts = 0;
    const inspected = [];
    const api = {inspectBackup(path) {inspected.push(path); return inspection.promise;}};
    const choose = handler('chooseRestoreFolder', '\n  async restoreSelectedBackup()', () => {picks++; return picker.promise;}, api);
    const restore = handler('restoreSelectedBackup', '\n  bytes(', null, api, async () => {prompts++; return false;});
    const pending = choose.call(ctx);
    if (scenario === 'already-busy' || scenario === 'not-initialized') {
      await pending;
      assert.equal(picks, 0);
      assert.equal(ctx.busy, scenario === 'already-busy');
      assert.equal(ctx.restoreCandidate, original);
      return;
    }
    assert.equal(ctx.busy, true, 'lock before native picker');
    assert.equal(picks, 1);
    if (scenario === 'double-picker') {await choose.call(ctx); assert.equal(picks, 1);}
    if (scenario === 'restore-during-picker') {await restore.call(ctx); assert.equal(prompts, 0);}
    if (scenario === 'picker-error') picker.reject(new Error('picker failed'));
    else if (scenario === 'cancel') picker.resolve(null);
    else {
      picker.resolve('backup-new');
      await Promise.resolve();
      assert.deepEqual(inspected, ['backup-new']);
      assert.equal(ctx.busy, true, 'lock through inspection');
      if (scenario === 'restore-during-inspect') {await restore.call(ctx); assert.equal(prompts, 0);}
      if (scenario === 'inspect-error') inspection.reject(new Error('inspection failed'));
      else inspection.resolve(candidate);
    }
    await pending;
    assert.equal(ctx.busy, false, 'release lock on every exit');
    assert.equal(ctx.restoreCandidate, scenario === 'cancel' ? original :
      ['picker-error','inspect-error'].includes(scenario) ? null : candidate);
    if (scenario === 'cancel') assert.equal(ctx.errorMessage, 'old error');
    if (scenario.endsWith('error')) assert.ok(ctx.errorMessage.includes('failed'));
  });
}


// Re-entering the same view must not revive an old native dialog or inspection.
for (const scenario of ['picker-return','picker-return-error','inspect-return','inspect-return-error','consent-return','consent-return-error','consent-current','submitted-return-error']) {
  test('backup view generation: ' + scenario, async () => {
    const picker = deferred(), inspection = deferred(), consent = deferred(), write = deferred();
    const previous = {directory:'backup-old',verified:true}, candidate = {directory:'backup-new',verified:true};
    const ctx = {busy:false,initialized:true,section:'settings',settingsTab:'backup',csvExportContext:0,
      batchState:null,metadataImportUnknown:false,metadataImport:null,metadataSource:null,restoreCandidate:previous,
      selectedArtworkIds:new Set(['old-art']), selectedCollectorIds:new Set(['old-collector']), selectedCertificateIds:new Set(['old-cert']), certificateRequest:0, receiptAttachmentLoadVersion:0, tr:x=>x, lastRestore:{previousArchive:'previous'}, errorMessage:'old error',notice:'old notice',error:String,
      change:{detectChanges(){}}, closeGallery(){}, refresh:async()=>{},loadAllocationPlan:async()=>{},loadSchedule:async()=>{},loadRestoredSettings:async()=>{},loadRestoredCodePolicy:async()=>{}};
    const reads=[],writes=[];
    const api={inspectBackup(path){reads.push(path);return inspection.promise;},
      restoreBackup(path){writes.push(path);return write.promise;}};
    const choose=handler('chooseRestoreFolder','\n  async restoreSelectedBackup()',()=>picker.promise,api);
    const restore=handler('restoreSelectedBackup','\n  bytes(',null,api,()=>consent.promise);
    // Use the actual tab transition method, including its generation update.
    const first=source.indexOf('  selectSettingsTab('),last=source.indexOf('  goToSettings(',first);
    assert.ok(first>=0 && last>first);
    const select=new Function('return ({'+source.slice(first,last).replace('(tab: SettingsTab): void','(tab)')+'}).selectSettingsTab')();
    function leaveReturn(){
      select.call(ctx,'export');select.call(ctx,'backup');
      ctx.errorMessage='new view error';ctx.notice='new view notice';
    }
    if(scenario.startsWith('picker') || scenario.startsWith('inspect')){
      const pending=choose.call(ctx);
      assert.equal(ctx.busy,true);
      if(scenario.startsWith('picker'))leaveReturn();
      if(scenario==='picker-return-error')picker.reject(Error('obsolete picker'));
      else picker.resolve('backup-new');
      await Promise.resolve();
      if(scenario.startsWith('inspect')){assert.deepEqual(reads,['backup-new']);leaveReturn();}
      if(scenario==='inspect-return-error')inspection.reject(Error('obsolete inspection'));
      else inspection.resolve(candidate);
      await pending;
      assert.deepEqual(reads,scenario.startsWith('inspect')?['backup-new']:[]);
      assert.equal(ctx.restoreCandidate,scenario.startsWith('inspect')?null:previous);
      assert.equal(ctx.errorMessage,'new view error');
    }else{
      const pending=restore.call(ctx);
      assert.equal(ctx.busy,true);
      assert.deepEqual(writes,[]);
      if(scenario.startsWith('consent-return'))leaveReturn();
      if(scenario==='consent-return-error')consent.reject(Error('obsolete consent'));
      else consent.resolve(true);
      await Promise.resolve();
      if(scenario==='submitted-return-error'){
        assert.deepEqual(writes,['backup-old']);leaveReturn();write.reject(Error('uncertain restore'));
      }else write.resolve({previousArchive:'saved-before-restore'});
      await pending;
      const submitted=scenario==='consent-current'||scenario==='submitted-return-error';
      assert.deepEqual(writes,submitted?['backup-old']:[]);
      assert.equal(ctx.restoreCandidate,submitted?null:previous);
      if(scenario.startsWith('consent-return'))assert.equal(ctx.errorMessage,'new view error');
      if(scenario==='submitted-return-error')assert.equal(ctx.errorMessage,'Error: uncertain restore');
    }
    assert.equal(ctx.busy,false);
  });
}

for (const scenario of ['success','uncertain','malformed','refresh-reported','allocation-rejected','schedule-reported','uncertain-and-read-error','settings-rejected','policy-rejected']) {
  test('restore readback: '+scenario, async () => {
    const reads=[], writes=[];
    const ctx={busy:false,initialized:true,section:'settings',settingsTab:'backup',csvExportContext:0,
      batchState:null,metadataImportUnknown:false,metadataImport:null,metadataSource:null,
      restoreCandidate:{directory:'backup-A',verified:true},lastRestore:{previousArchive:'old'},
      thumbnails:{same:'old'},collectorThumbs:{same:'old'},selectedArtworkIds:new Set(['same']),
      selectedCollectorIds:new Set(['same']),selectedCertificateIds:new Set(['same']),
      certificateRequest:3,receiptAttachmentLoadVersion:4,selectedReceiptSale:{id:'old'},
      notice:'old success',errorMessage:'',tr:x=>x,error:String,change:{detectChanges(){}},
      closeGallery(){reads.push('close');},
      async refresh(){
        reads.push('archive'); assert.equal(this.busy,true);
        assert.deepEqual(this.thumbnails,{}); assert.deepEqual(this.collectorThumbs,{});
        assert.equal(this.selectedArtworkIds.size,0); assert.equal(this.selectedCollectorIds.size,0);
        assert.equal(this.selectedCertificateIds.size,0); assert.equal(this.certificateRequest,4);
        assert.equal(this.receiptAttachmentLoadVersion,5); assert.equal(this.selectedReceiptSale,null);
        if(scenario==='refresh-reported'||scenario==='uncertain-and-read-error')this.errorMessage='archive read failed';
      },
      async loadAllocationPlan(){reads.push('allocation');if(scenario==='allocation-rejected')throw Error('allocation read failed');},
      async loadSchedule(){reads.push('schedule');if(scenario==='schedule-reported')this.errorMessage='schedule read failed';},
      selectLanguage(){reads.push('language');assert.equal(this.languageChoice,'de');}
    };
    const api={async restoreBackup(path){
      writes.push(path);
      if(scenario.startsWith('uncertain'))throw Error('restore IPC lost');
      return scenario==='malformed'?{}:{previousArchive:'saved-before-restore'};
    }, async getSettings(){reads.push('settings');assert.equal(ctx.busy,true);if(scenario==='settings-rejected')throw Error('settings read failed');return {artist_name:'Restored artist',artist_coefficient:3,base_price_cm2_cents:25,default_tax_bp:1200,ui_language:'de'};},
      async getArchiveCodePolicy(){reads.push('policy');assert.equal(ctx.busy,true);if(scenario==='policy-rejected')throw Error('policy read failed');return {prefix:'NEW',scope:'YEAR',padding:5,separator:'-'};}};
    for (const [name,end] of [['loadRestoredSettings','  private async loadRestoredCodePolicy'],['loadRestoredCodePolicy','  async loadFinanceYear']]) {
      const first=source.indexOf('  private async '+name+'()'), last=source.indexOf(end,first+1);
      assert.ok(first>=0 && last>first);
      ctx[name]=new Function('api','return ({'+source.slice(first,last).replace('private async','async').replace('(): Promise<void>','()')+'}).'+name)(api);
    }
    const restore=handler('restoreSelectedBackup','\n  bytes(',null,api,async()=>true);
    await restore.call(ctx);
    assert.deepEqual(writes,['backup-A']);
    assert.deepEqual(reads,['close','archive','allocation','schedule','settings',...(scenario==='settings-rejected'?[]:['language']),'policy']);
    if(scenario!=='settings-rejected'){
      assert.equal(ctx.settings.artist_name,'Restored artist');assert.equal(ctx.settingsDraft.artist_name,'Restored artist');
      assert.notEqual(ctx.settings,ctx.settingsDraft);assert.equal(ctx.rateEuro,.25);assert.equal(ctx.defaultTaxPercent,12);
      assert.equal(ctx.profileDraft.coefficient,3);assert.equal(ctx.profileDraft.name,'');
    }
    if(scenario!=='policy-rejected')assert.equal(ctx.codePolicy.prefix,'NEW');
    assert.equal(ctx.restoreCandidate,null);
    assert.equal(ctx.busy,false);
    if(scenario==='success'){
      assert.match(ctx.notice,/saved-before-restore/);
      assert.equal(ctx.errorMessage,'');
    }else{
      assert.equal(ctx.notice,''); assert.ok(ctx.errorMessage);
      if(scenario.startsWith('uncertain'))assert.match(ctx.errorMessage,/restore IPC lost/);
      if(scenario==='malformed')assert.equal(ctx.lastRestore,null);
      if(scenario.includes('reported')||scenario.includes('rejected')||scenario.includes('read-error')){
        assert.match(ctx.errorMessage,/Rilettura archivio non riuscita/);
        assert.match(ctx.errorMessage,/read failed/);
        assert.equal(ctx.initialized,false);
        assert.equal(ctx.archiveRecoveryError,ctx.errorMessage);
      } else assert.ok(!ctx.archiveRecoveryError);
    }
    await restore.call(ctx);
    assert.deepEqual(writes,['backup-A']);
  });
}

// The persistent recovery screen must not leave the old archive controls mounted.
test('failed recovery blocks the UI and shared mutation runner', async () => {
  const template=readFileSync(new URL('../src/app/app.component.html',import.meta.url),'utf8');
  assert.ok(template.startsWith('<ng-container *ngIf="!archiveRecoveryError; else archiveRecoveryBlocked">'));
  assert.match(template, /<\/ng-container>\s*<ng-template #archiveRecoveryBlocked>\s*<main class="workspace">\s*<div class="alerts" role="alert">\s*<div class="alert error">\{\{ archiveRecoveryError \}\}/);
  const first=source.indexOf('  private async run(action:'), last=source.indexOf('  async verifyArtworkMedia()',first);
  const code=source.slice(first,last).replace('private async run(action: () => Promise<unknown>, success: string): Promise<boolean>','async run(action, success)');
  const run=new Function('return ({'+code+'}).run')();
  let writes=0, reads=0;
  const ctx={archiveRecoveryError:'restart required',busy:false,notice:'',errorMessage:'',change:{detectChanges(){}},refresh:async()=>{reads++;}};
  assert.equal(await run.call(ctx,async()=>{writes++;},'success'),false);
  assert.equal(writes,0);assert.equal(reads,0);assert.equal(ctx.archiveRecoveryError,'restart required');
  ctx.archiveRecoveryError='';
  assert.equal(await run.call(ctx,async()=>{writes++;},'success'),true);
  assert.equal(writes,1);assert.equal(reads,1);
});
