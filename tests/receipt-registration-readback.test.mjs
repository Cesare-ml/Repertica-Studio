import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
async function exercise(source, assert) {
  const handler = source.match(/  async saveSaleReceipt\(\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(handler);
  const compiled = handler.replace(': Promise<void>', '').replace(': SaleReceiptInput', '')
    .replace(': SaleReceipt | undefined', '');
  let passed = 0;
  const failures = [];
  for (const scenario of ['normal','duplicate','no-balance','busy','loading','uninitialized','blocked','bad-date',
    'wrong-sale','overpay','ipc-reject','ipc-reject-after-commit','readback-error','readback-throws',
    'wrong-reply','old-id','missing-readback','wrong-balance','wrong-details','switch']) {
    try {
      const sale = {id:'sale',amount_cents:10000};
      const balance = {sale_id:'sale',sale_cents:10000,received_cents:1000,outstanding_cents:9000};
      const old = {id:'old',sale_id:'sale',amount_cents:1000};
      const draft = {amount_eur:20,received_at:'2026-12-01',method:'cash',reference:' proof ',notes:'note'};
      let writes=0, refreshes=0, attachments=0, result;
      let release;
      const gate = new Promise(resolve=>{release=resolve;});
      const ctx = {busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
        archiveRecoveryError:scenario==='blocked'?'existing block':'',selectedReceiptSale:sale,sales:[sale],
        receipts:[old],balancesBySale:scenario==='no-balance'?{}:{sale:balance},receiptDraft:draft,
        errorMessage:'',notice:'',tr:s=>s,error:e=>String(e),change:{detectChanges(){}},
        balanceForSale:()=>balance,run:async(action, success)=>{if(ctx.busy||ctx.archiveRecoveryError)return false;ctx.busy=true;try {await action();ctx.notice=success;await ctx.refresh();return true;}catch(e){ctx.errorMessage=String(e);return false;}finally{ctx.busy=false;}},
        refresh:async()=>{refreshes++;if(scenario==='readback-throws')throw Error('readback');
          if(scenario==='readback-error'){ctx.errorMessage='readback';return;}
          if(result && scenario!=='missing-readback')ctx.receipts=[old,{...result, ...(scenario==='wrong-details'?{notes:'changed'}:{})}];
          if(result && scenario!=='wrong-balance')ctx.balancesBySale={sale:{...balance,received_cents:3000,outstanding_cents:7000}};},
        loadReceiptAttachments:async id=>{assert.equal(id,'sale');assert.equal(ctx.busy,true);attachments++;}
      };
      if(scenario==='bad-date')draft.received_at='2026-02-30';
      if(scenario==='wrong-sale')ctx.sales=[];
      if(scenario==='overpay')draft.amount_eur=100;
      const api={recordSaleReceipt:async input=>{writes++;result={...input,id:'new',created_at:'time'};
        if(scenario==='duplicate')await gate;
        if(scenario==='ipc-reject'){result=undefined;throw Error('ipc');}
        if(scenario==='ipc-reject-after-commit')throw Error('ipc');
        if(scenario==='wrong-reply')return {...result,sale_id:'other'};
        if(scenario==='old-id')return {...result,id:'old'};
        if(scenario==='switch')ctx.selectedReceiptSale={id:'other',amount_cents:200};
        return result;}};
      Object.assign(ctx,new Function('api','return ({'+compiled+'})')(api));
      const first=ctx.saveSaleReceipt();
      if(scenario==='duplicate'){const second=ctx.saveSaleReceipt();release();await second;}
      await first;
      const blocked=['no-balance','busy','loading','uninitialized','blocked','bad-date','wrong-sale','overpay'].includes(scenario);
      const uncertain=['ipc-reject','ipc-reject-after-commit','readback-error','readback-throws','wrong-reply','old-id','missing-readback','wrong-balance','wrong-details'].includes(scenario);
      assert.equal(writes,blocked?0:1,scenario);
      assert.equal(refreshes,blocked?0:1,scenario);
      assert.equal(ctx.busy,scenario==='busy',scenario);
      if(uncertain){assert.ok(ctx.archiveRecoveryError,scenario);assert.equal(ctx.initialized,false,scenario);
        assert.equal(ctx.notice,'',scenario);assert.equal(ctx.receiptDraft,draft,scenario);
        await ctx.saveSaleReceipt();assert.equal(writes,1,scenario);}
      else if(!blocked){assert.equal(ctx.notice,'Incasso registrato',scenario);
        assert.equal(attachments,scenario==='switch'?0:1,scenario);
        if(scenario!=='switch'){assert.equal(ctx.receiptDraft.amount_eur,null,scenario);assert.equal(ctx.receiptDraft.reference,null,scenario);}}
      passed++;
    } catch(e) {failures.push([scenario,String(e)]);}
  }
  return {passed,failures};
}
test('local receipt registration locks write and verifies authoritative readback', async () => {
  const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
  const result = await exercise(source, assert);
  assert.deepEqual(result.failures, []);
  assert.equal(result.passed, 20);
});
