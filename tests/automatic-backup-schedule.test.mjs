import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/app/app.component.html', import.meta.url), 'utf8');
const config = { enabled:true, frequency:'DAILY', time_of_day:'20:00', weekday:0, day_of_month:1, destination:'/backup', keep_last:5 };
const receipt = d => ({ ...d, last_status:'OK' });
function deferred() {
  let resolve,reject; const promise = new Promise((a,b)=>{resolve=a;reject=b;}); return {promise,resolve,reject};
}
function context(api,open) {
  const start = source.indexOf('  private sameScheduleConfig('), end = source.indexOf('  async loadAllocationPlan()',start);
  assert.ok(start>=0 && end>start);
  const methods = source.slice(start,end)
    .replace('private sameScheduleConfig(a: BackupScheduleInput, b: BackupScheduleInput): boolean','sameScheduleConfig(a,b)')
    .replace('private scheduleInput(): BackupScheduleInput | null','scheduleInput()')
    .replace('private normalizedScheduleConfig(d: BackupScheduleInput): BackupScheduleInput | null','normalizedScheduleConfig(d)')
    .replace('get scheduleDraftDiffers(): boolean','get scheduleDraftDiffers()')
    .replace('useSavedBackupSchedule(): void','useSavedBackupSchedule()')
    .replace('get canRunScheduledBackup(): boolean','get canRunScheduledBackup()')
    .replaceAll('(): Promise<void>', '()');
  const ctx = new Function('api','open','return new (class {'+methods+'})()')(api,open);
  return Object.assign(ctx,{ busy:false,initialized:true,section:'settings',settingsTab:'backup',csvExportContext:0,
    schedule:receipt(config),scheduleDraft:{...config},notice:'old notice',errorMessage:'old error',tr:x=>x,error:String,
    change:{detectChanges(){}} });
}
test('automatic schedule fields and execution are disabled appropriately',()=>{
  assert.ok(html.includes('(click)="runBackupNow()" [disabled]="!canRunScheduledBackup"'));
  for(const name of ['enabled','frequency','weekday','day_of_month','time_of_day','keep_last'])
    assert.ok(html.includes('[(ngModel)]="scheduleDraft.'+name+'" [disabled]="busy || !initialized"'));
});
for(const scenario of ['normal','cancel','blank','array','error','double','leave-return','edit','replace','disabled','wrong-tab','uninitialized','busy']){
  test('automatic destination: '+scenario,async()=>{
    const pick=deferred(),calls=[];
    const c=context({},x=>{calls.push(x);return pick.promise;});
    if(scenario==='disabled')c.scheduleDraft.enabled=false;
    if(scenario==='wrong-tab')c.settingsTab='archive';
    if(scenario==='uninitialized')c.initialized=false;
    if(scenario==='busy')c.busy=true;
    const p=c.chooseScheduleDestination();
    if(['disabled','wrong-tab','uninitialized','busy'].includes(scenario)){
      await p;assert.equal(calls.length,0);assert.equal(c.busy,scenario==='busy');return;
    }
    assert.equal(c.busy,true);
    if(scenario==='double')await c.chooseScheduleDestination();
    if(scenario==='leave-return')c.csvExportContext+=2;
    if(scenario==='edit')c.scheduleDraft.keep_last=4;
    if(scenario==='replace')c.scheduleDraft={...config};
    if(scenario==='error')pick.reject(Error('picker failed'));
    else pick.resolve(scenario==='cancel'?null:scenario==='blank'?'   ':scenario==='array'?['/new']:'/new');
    await p;
    assert.equal(calls.length,1);assert.equal(c.busy,false);
    assert.equal(c.scheduleDraft.destination,['normal','double'].includes(scenario)?'/new':'/backup');
    assert.equal(c.schedule.destination,'/backup');
    if(scenario==='error')assert.equal(c.errorMessage,'Error: picker failed');
  });
}
for(const scenario of ['normal','double','leave-return','edit','error','mismatch','null-retention','bad-time','blank-dest','disabled','wrong-tab','uninitialized','busy']){
  test('automatic schedule save: '+scenario,async()=>{
    const reply=deferred(),calls=[];
    const c=context({saveBackupSchedule:x=>{calls.push(x);return reply.promise;}});
    c.scheduleDraft.destination='/new';
    if(scenario==='null-retention')c.scheduleDraft.keep_last=null;
    if(scenario==='bad-time')c.scheduleDraft.time_of_day='24:00';
    if(scenario==='blank-dest')c.scheduleDraft.destination=' ';
    if(scenario==='disabled'){c.scheduleDraft.enabled=false;c.scheduleDraft.destination=null;}
    if(scenario==='wrong-tab')c.settingsTab='archive';
    if(scenario==='uninitialized')c.initialized=false;
    if(scenario==='busy')c.busy=true;
    const p=c.saveBackupSchedule();
    if(['null-retention','bad-time','blank-dest','wrong-tab','uninitialized','busy'].includes(scenario)){
      await p;assert.equal(calls.length,0);assert.equal(c.busy,scenario==='busy');return;
    }
    assert.equal(c.busy,true);assert.equal(c.schedule,null);assert.equal(c.canRunScheduledBackup,false);
    if(scenario==='double')await c.saveBackupSchedule();
    if(scenario==='leave-return'){c.csvExportContext+=2;c.notice='new view';}
    if(scenario==='edit')c.scheduleDraft.keep_last=3;
    if(scenario==='error')reply.reject(Error('lost'));
    else reply.resolve(receipt(scenario==='mismatch'?{...calls[0],destination:'/wrong'}:calls[0]));
    await p;assert.equal(c.busy,false);assert.equal(calls.length,1);assert.equal(calls[0].keep_last,5);
    if(['error','mismatch'].includes(scenario)){assert.equal(c.schedule,null);assert.equal(c.canRunScheduledBackup,false);}
    else {assert.equal(c.schedule.destination,scenario==='disabled'?null:'/new');assert.equal(c.canRunScheduledBackup,!['edit','disabled'].includes(scenario));}
    if(scenario==='leave-return')assert.equal(c.notice,'new view');
    if(scenario==='edit')assert.equal(c.scheduleDraft.keep_last,3);
  });
}
for(const scenario of ['normal','dirty-path','dirty-retention','unknown','busy','wrong-tab','double','leave-return','failed','lost','mismatch']){
  test('automatic backup execution: '+scenario,async()=>{
    const reply=deferred();let calls=0;
    const c=context({runBackupNow:()=>{calls++;return reply.promise;}});
    if(scenario==='dirty-path')c.scheduleDraft.destination='/new';
    if(scenario==='dirty-retention')c.scheduleDraft.keep_last=4;
    if(scenario==='unknown')c.schedule=null;
    if(scenario==='busy')c.busy=true;
    if(scenario==='wrong-tab')c.settingsTab='archive';
    const p=c.runBackupNow();
    if(['dirty-path','dirty-retention','unknown','busy','wrong-tab'].includes(scenario)){
      await p;assert.equal(calls,0);return;
    }
    assert.equal(c.busy,true);
    if(scenario==='double')await c.runBackupNow();
    if(scenario==='leave-return'){c.csvExportContext+=2;c.notice='new view';}
    if(scenario==='lost')reply.reject(Error('lost'));
    else reply.resolve(scenario==='failed'?{...receipt(config),last_status:'ERROR',last_message:'disk unavailable'}:receipt(scenario==='mismatch'?{...config,destination:'/other'}:config));
    await p;assert.equal(calls,1);assert.equal(c.busy,false);
    if(['lost','mismatch'].includes(scenario)){assert.equal(c.schedule,null);assert.equal(c.canRunScheduledBackup,false);}
    if(scenario==='failed')assert.equal(c.errorMessage,'disk unavailable');
    if(scenario==='leave-return')assert.equal(c.notice,'new view');
    if(['normal','double'].includes(scenario))assert.equal(c.notice,'Backup completato');
  });
}

const fullReceipt = d => ({...d,last_status:'OK',last_success_at:'2026-12-01T20:00:00',
  last_attempt_at:'2026-12-01T20:00:00',last_message:null,last_directory:'/backup/copy',next_run_at:'2026-12-02T20:00:00'});
test('recovery controls distinguish unknown or dirty persisted schedule',()=>{
  assert.ok(html.includes('(click)="recoverBackupSchedule()" [disabled]="busy || !initialized"'));
  assert.ok(html.includes('(click)="saveBackupSchedule()" [disabled]="busy || !initialized || !schedule"'));
  assert.ok(html.includes('*ngIf="scheduleDraftDiffers"'));
  assert.ok(html.includes('(click)="useSavedBackupSchedule()"'));
});
for(const scenario of ['normal','unknown','dirty','edit-during-read','leave-return','error','invalid','invalid-status','invalid-metadata','event','double','wrong-tab','uninitialized','busy']){
  test('read-only schedule recovery: '+scenario,async()=>{
    const reply=deferred(); let reads=0,writes=0,runs=0;
    const c=context({getBackupSchedule:()=>{reads++;return reply.promise;},saveBackupSchedule:()=>{writes++;},runBackupNow:()=>{runs++;}});
    if(scenario==='unknown')c.schedule=null;
    if(scenario==='dirty')c.scheduleDraft.destination='/draft';
    if(scenario==='wrong-tab')c.settingsTab='archive';
    if(scenario==='uninitialized')c.initialized=false;
    if(scenario==='busy')c.busy=true;
    const previous=c.schedule, draft=c.scheduleDraft;
    const p=c.recoverBackupSchedule();
    if(['wrong-tab','uninitialized','busy'].includes(scenario)){
      await p;assert.equal(reads,0);assert.equal(c.busy,scenario==='busy');return;
    }
    assert.equal(c.busy,true);
    if(scenario==='double')await c.recoverBackupSchedule();
    if(scenario==='leave-return'){c.csvExportContext+=2;c.notice='new view';}
    if(scenario==='edit-during-read')draft.keep_last=9;
    const newer=fullReceipt({...config,keep_last:7});
    if(scenario==='event')c.schedule=newer;
    const saved=fullReceipt({...config,keep_last:scenario==='dirty'?3:5});
    if(scenario==='error')reply.reject(Error('lost'));
    else reply.resolve(scenario==='invalid'?{...saved,keep_last:-1}:scenario==='invalid-status'?{...saved,last_status:'UNKNOWN'}:scenario==='invalid-metadata'?{...saved,last_message:42}:saved);
    await p;
    assert.equal(reads,1);assert.equal(writes,0);assert.equal(runs,0);assert.equal(c.busy,false);assert.equal(c.scheduleDraft,draft);
    assert.equal(draft.keep_last,scenario==='edit-during-read'?9:5);
    assert.equal(draft.destination,scenario==='dirty'?'/draft':'/backup');
    if(['error','invalid','invalid-status','invalid-metadata'].includes(scenario)){
      assert.equal(c.schedule,null);assert.equal(c.canRunScheduledBackup,false);
      await c.saveBackupSchedule();await c.runBackupNow();assert.equal(writes,0);assert.equal(runs,0);
    }else if(scenario==='leave-return'){assert.equal(c.schedule,previous);assert.equal(c.notice,'new view');}
    else if(scenario==='event'){assert.equal(c.schedule,newer);assert.equal(c.canRunScheduledBackup,false);}
    else {assert.equal(c.schedule,saved);assert.equal(c.scheduleDraftDiffers,['dirty','edit-during-read'].includes(scenario));assert.equal(c.canRunScheduledBackup,!c.scheduleDraftDiffers);}
  });
}
for(const scenario of ['normal','unknown','busy','wrong-tab','uninitialized','invalid']){
  test('explicit adoption of saved schedule: '+scenario,()=>{
    const c=context({});c.scheduleDraft.destination='/unsaved';
    c.schedule=fullReceipt({...config,keep_last:8});
    if(scenario==='unknown')c.schedule=null;
    if(scenario==='busy')c.busy=true;
    if(scenario==='wrong-tab')c.settingsTab='archive';
    if(scenario==='uninitialized')c.initialized=false;
    if(scenario==='invalid')c.schedule.keep_last=-1;
    const draft=c.scheduleDraft, saved=c.schedule;
    c.useSavedBackupSchedule();
    assert.equal(c.schedule,saved);
    if(scenario==='normal'){
      assert.deepEqual(c.scheduleDraft,{...config,keep_last:8});
      assert.equal(c.scheduleDraftDiffers,false);assert.equal(c.canRunScheduledBackup,true);
      assert.notEqual(c.scheduleDraft,saved);
    }else assert.equal(c.scheduleDraft,draft);
  });
}
test('unknown saved schedule cannot be overwritten by a default draft',async()=>{
  let writes=0;const c=context({saveBackupSchedule:()=>{writes++;}});c.schedule=null;
  await c.saveBackupSchedule();assert.equal(writes,0);assert.equal(c.schedule,null);
});
