import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

// Execute the real methods with synthetic IPC; no native archive or network.
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const method = name => source.match(new RegExp('  (?:private )?async ' + name + '\\([^\\n]*[\\s\\S]*?\\n  \\}'))?.[0];
const compile = api => {
  const handlers = ['deleteSaleReceipt','removeReceiptFile','confirmReceiptRemoval'].map(name => {
    const body = method(name);
    assert.ok(body);
    return body.replace('private async ', 'async ').replace('receipt: SaleReceipt', 'receipt')
      .replace(', documentOnly: boolean', ', documentOnly').replace(': Promise<void>', '');
  });
  return new Function('confirmed','api','return ({' + handlers.join(',') + '})')(confirmed,api);
};
for (const documentOnly of [false,true]) {
  for (const scenario of ['accept','duplicate','cancel','reject','busy','loading','attachments-loading','uninitialized',
    'blocked','wrong-section','unknown-file','wrong-file-state','wrong-file-owner','wrong-sale','missing-receipt',
    'duplicate-receipt','missing-sale','invalid-balance','switch-sale','close','section','navigate-return','reload',
    'receipt-replaced','receipt-mutated','file-changed','file-mutated','balance-mutated','blocked-after-confirm',
    'metadata-changed','metadata-error','navigate-during-read','ipc-error','refresh-error','refresh-rejected',
    'both-errors','metadata-readback-error','attachment-remains','target-not-updated','other-receipt-lost',
    'other-receipt-altered','balance-altered','sale-lost','plan-altered','stale-list','switch-during-write',
    'attachment-reload-error','derived-status-change','reordered-receipts']) {
    if (!documentOnly && ['wrong-file-owner','file-mutated'].includes(scenario)) continue;
    test((documentOnly ? 'detach' : 'delete') + ' local receipt: ' + scenario, async () => {
      const sale = {id:'a',amount_cents:1000,artwork_title:'Synthetic'};
      const receipt = {id:'target',sale_id:'a',amount_cents:200,received_at:'2026-12-01',reference:'synthetic'};
      const other = {id:'other',sale_id:'a',amount_cents:300,received_at:'2026-12-02',reference:null};
      const file = {receipt_id:scenario === 'wrong-file-owner' ? 'other' : 'target',original_name:'proof.pdf',sha256:'synthetic'};
      const balance = {sale_id:'a',sale_cents:1000,received_cents:500,outstanding_cents:500};
      const plan = [{id:'p',sale_id:'a',position:1,due_date:'2027-01-01',amount_cents:1000,notes:null,paid_cents:500,status:'PARTIAL'}];
      if (scenario === 'invalid-balance') balance.received_cents = 1;
      const receipts = scenario === 'missing-receipt' ? [other] : scenario === 'duplicate-receipt' ? [receipt,{...receipt},other] : [receipt,other];
      const calls = [];
      let answer,reject,prompts=0,refreshed=0,reloaded=0,reads=0;
      globalThis.window = {confirm:()=>{prompts++;return new Promise((resolve,fail)=>{answer=resolve;reject=fail;});}};
      const shownFile = scenario === 'wrong-file-state' ? (documentOnly ? null : file) : (documentOnly ? file : null);
      const ctx = {
        busy:scenario === 'busy',loading:scenario === 'loading',receiptAttachmentsLoading:scenario === 'attachments-loading',
        initialized:scenario !== 'uninitialized',archiveRecoveryError:scenario === 'blocked' ? 'blocked' : '',
        section:scenario === 'wrong-section' ? 'overview' : 'sales',csvExportContext:1,
        selectedReceiptSale:scenario === 'wrong-sale' ? {id:'b'} : sale,
        receipts,sales:scenario === 'missing-sale' ? [] : [sale],installments:plan,balancesBySale:{a:balance},
        receiptAttachmentLoadVersion:1,receiptAttachments:scenario === 'unknown-file' ? {} : {target:shownFile},
        receiptPreview:{name:'preview'},notice:'',errorMessage:'',tr:String,error:String,date:String,euros:String,
        change:{detectChanges(){}},
        refresh:async()=>{
          assert.equal(ctx.busy,true,scenario);refreshed++;
          if (['refresh-error','both-errors'].includes(scenario)) {ctx.errorMessage='Refresh failed';return;}
          if (scenario === 'refresh-rejected') throw Error('Refresh failed');
          ctx.sales=scenario === 'sale-lost' ? [] : [{...sale}];
          if (scenario !== 'stale-list') {
            ctx.receipts=receipts.filter(item=>scenario === 'target-not-updated' ? (documentOnly ? item.id !== 'target' : true) :
              (documentOnly || item.id !== 'target')).map(item=>({...item}));
            if (scenario === 'other-receipt-lost') ctx.receipts=ctx.receipts.filter(item=>item.id !== 'other');
            if (scenario === 'other-receipt-altered') ctx.receipts.find(item=>item.id === 'other').reference='changed';
            if (scenario === 'reordered-receipts') ctx.receipts.reverse();
          }
          ctx.installments=plan.map(item=>({...item,paid_cents:documentOnly ? 500 : 300}));
          if (scenario === 'plan-altered') ctx.installments[0].amount_cents--;
          if (scenario === 'derived-status-change') ctx.installments[0].status='OVERDUE';
          ctx.balancesBySale={a:{...balance,received_cents:documentOnly ? 500 : 300,outstanding_cents:documentOnly ? 500 : 700}};
          if (scenario === 'balance-altered') ctx.balancesBySale.a.outstanding_cents++;
        },
        loadReceiptAttachments:async id=>{
          assert.equal(ctx.busy,true,scenario);assert.equal(id,'a',scenario);reloaded++;
          if (scenario === 'attachment-reload-error') ctx.errorMessage='Attachment reload failed';
        }
      };
      const write=async(operation,id)=>{
        assert.equal(ctx.busy,true,scenario);calls.push([operation,id]);
        if (['ipc-error','both-errors'].includes(scenario)) throw Error('IPC failed');
        if (scenario === 'switch-during-write') ctx.selectedReceiptSale={id:'b'};
      };
      Object.assign(ctx,compile({
        getReceiptAttachment:async id=>{
          assert.equal(ctx.busy,true,scenario);assert.equal(id,'target',scenario);reads++;
          if (reads === 1) {
            if (scenario === 'metadata-error') throw Error('Metadata failed');
            if (scenario === 'metadata-changed') return documentOnly ? {...file,original_name:'changed.pdf'} : file;
            if (scenario === 'navigate-during-read') ctx.csvExportContext++;
            return documentOnly ? {...file} : null;
          }
          if (scenario === 'metadata-readback-error') throw Error('Metadata readback failed');
          return scenario === 'attachment-remains' ? file : null;
        },
        deleteSaleReceipt:id=>write('receipt',id),removeReceiptAttachment:id=>write('file',id)
      }));
      const remove=()=>documentOnly ? ctx.removeReceiptFile(receipt) : ctx.deleteSaleReceipt(receipt);
      try {
        const pending=remove();
        assert.deepEqual(calls,[],scenario);
        const blocked=['busy','loading','attachments-loading','uninitialized','blocked','wrong-section','unknown-file',
          'wrong-file-state','wrong-file-owner','wrong-sale','missing-receipt','duplicate-receipt','missing-sale','invalid-balance'].includes(scenario);
        if (blocked) {
          if (answer) answer(false);
          await pending;assert.equal(prompts,0,scenario);assert.equal(ctx.busy,scenario === 'busy',scenario);return;
        }
        assert.equal(prompts,1,scenario);assert.equal(ctx.busy,true,scenario);
        if (scenario === 'duplicate') {await remove();assert.equal(prompts,1);}
        if (scenario === 'switch-sale') ctx.selectedReceiptSale={id:'b'};
        if (scenario === 'close') ctx.selectedReceiptSale=null;
        if (scenario === 'section') ctx.section='overview';
        if (scenario === 'navigate-return') ctx.csvExportContext+=2;
        if (scenario === 'reload') ctx.receiptAttachmentLoadVersion++;
        if (scenario === 'receipt-replaced') ctx.receipts=[{...receipt},other];
        if (scenario === 'receipt-mutated') receipt.amount_cents++;
        if (scenario === 'file-changed') ctx.receiptAttachments.target=documentOnly ? {...file} : file;
        if (scenario === 'file-mutated') file.original_name='different.pdf';
        if (scenario === 'balance-mutated') balance.received_cents++;
        if (scenario === 'blocked-after-confirm') ctx.archiveRecoveryError='blocked';
        if (scenario === 'reject') reject(Error('permission denied'));else answer(scenario !== 'cancel');
        await pending;
        const success=['accept','duplicate','switch-during-write','derived-status-change','reordered-receipts'].includes(scenario);
        const uncertain=['ipc-error','refresh-error','refresh-rejected','both-errors','metadata-readback-error','attachment-remains',
          'target-not-updated','other-receipt-lost','other-receipt-altered','balance-altered','sale-lost','plan-altered',
          'stale-list','attachment-reload-error'].includes(scenario);
        const preflight=['metadata-changed','metadata-error','navigate-during-read'].includes(scenario);
        const attempted=success || uncertain;
        assert.deepEqual(calls,attempted ? [[documentOnly ? 'file' : 'receipt','target']] : [],scenario);
        assert.equal(refreshed,attempted ? 1 : 0,scenario);
        assert.equal(reads,attempted ? 2 : preflight ? 1 : 0,scenario);
        assert.equal(reloaded,(success && scenario !== 'switch-during-write') || scenario === 'attachment-reload-error' ? 1 : 0,scenario);
        assert.equal(ctx.busy,false,scenario);
        assert.equal(ctx.notice,success ? (documentOnly ? 'Documento rimosso' : 'Incasso eliminato') : '',scenario);
        if (uncertain) {
          assert.equal(ctx.initialized,false,scenario);assert.match(ctx.archiveRecoveryError,/non verificabile/);
          assert.equal(ctx.receiptPreview,null,scenario);
          if (['ipc-error','both-errors'].includes(scenario)) assert.match(ctx.errorMessage,/IPC failed/);
          if (['refresh-error','refresh-rejected','both-errors'].includes(scenario)) assert.match(ctx.errorMessage,/Refresh failed/);
          if (scenario === 'metadata-readback-error') assert.match(ctx.errorMessage,/Metadata readback failed/);
          if (scenario === 'attachment-reload-error') assert.match(ctx.errorMessage,/Attachment reload failed/);
          await remove();assert.deepEqual(calls,[[documentOnly ? 'file' : 'receipt','target']],scenario);assert.equal(prompts,1,scenario);
        } else {
          assert.equal(ctx.initialized,true,scenario);
          if (scenario === 'metadata-changed') {assert.equal(ctx.receiptAttachments.target,undefined);assert.equal(ctx.receiptPreview,null);}
          if (scenario === 'metadata-error') assert.match(ctx.errorMessage,/Metadata failed/);
        }
      } finally {delete globalThis.window;}
    });
  }
}
