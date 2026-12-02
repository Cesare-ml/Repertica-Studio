import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emptyPayment, installmentRows } from '../src/app/payments.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const editor = readFileSync(new URL('../src/app/payment-plan.component.ts', import.meta.url), 'utf8');
const extract = (name, src = source) => {
  const match = src.match(new RegExp('  (?:private |async )?' + name + '\\([^\\n]*\\)[:][^\\n]* \\{[\\s\\S]*?\\n  \\}'));
  assert.ok(match, name);
  return match[0].replace('private ', '').replace(': string {', ' {').replace(': void {', ' {')
    .replace(': Promise<void> {', ' {').replace('(sale: Sale)', '(sale)')
    .replace(': readonly { id: string }[]', '').replace(': readonly unknown[]', '').replace(': readonly Installment[]', '');
};
const compile = api => new Function('api', 'emptyPayment', 'installmentRows', 'today',
  'return ({' + ['planEditSnapshot','startPlanEdit','savePlan'].map(n=>extract(n)).join(',') + '})'
)(api, emptyPayment, installmentRows, ()=>'2026-12-02');

const blocked = ['busy','loading','blocked','uninitialized','wrong-section','wrong-sale','closed','not-editing',
  'stale-context','stale-version','stale-receipts','stale-plan','stale-balance','missing-balance','duplicate-receipt',
  'duplicate-plan','bad-index','bad-sum','bad-date','long-note'];
const uncertain = ['ipc-error','refresh-error','read-error','same-arrays','missing-plan','wrong-note','wrong-amount',
  'wrong-date','wrong-position','reused-id','duplicate-id','stale-index','other-plan-lost','receipt-lost','sale-changed','balance-changed'];
for(const scenario of ['create','replace','same-date','double-click','derived-change',...blocked,...uncertain]){
  test('plan save: '+scenario, async()=>{
    const sale={id:'a',amount_cents:1000,artwork_title:'Synthetic'};
    const otherSale={id:'b',amount_cents:500};
    const old={id:'old',sale_id:'a',position:1,due_date:'2027-01-01',amount_cents:1000,notes:null};
    const other={id:'other',sale_id:'b',position:1,due_date:'2027-01-01',amount_cents:500,notes:null};
    const receipt={id:'r',sale_id:'a',amount_cents:200};
    const balance={sale_id:'a',sale_cents:1000,received_cents:200,outstanding_cents:800};
    const otherBalance={sale_id:'b',sale_cents:500,received_cents:0,outstanding_cents:500};
    let calls=[], refreshed=0;
    const ctx={busy:false,loading:false,initialized:true,archiveRecoveryError:'',section:'sales',selectedReceiptSale:sale,
      csvExportContext:1,receiptAttachmentLoadVersion:1,planEditing:false,planEditAnchor:null,
      sales:[sale,otherSale], receipts:[receipt], installments:scenario==='create'?[other]:[old,other],
      installmentsBySale:{a:scenario==='create'?[]:[old],b:[other]}, balancesBySale:{a:balance,b:otherBalance},
      notice:'',errorMessage:'',change:{detectChanges(){}},tr:String,error:String,
      refresh:async()=>{
        refreshed++;assert.equal(ctx.busy,true);assert.equal(ctx.notice,'');
        if(scenario==='refresh-error')throw Error('Refresh failed');
        if(scenario==='read-error'){ctx.errorMessage='Read failed';return;}
        if(scenario==='same-arrays')return;
        const rows=[...calls[0][1]].sort((a,b)=>a.due_date.localeCompare(b.due_date)).map((item,i)=>({
          ...item,id:'new'+i,sale_id:'a',position:i+1,paid_cents:i===0?200:0,status:'DUE'}));
        if(scenario==='missing-plan')rows.pop();
        if(scenario==='wrong-note')rows[0].notes='changed';
        if(scenario==='wrong-amount')rows[0].amount_cents++;
        if(scenario==='wrong-date')rows[0].due_date='2028-01-01';
        if(scenario==='wrong-position')rows[0].position++;
        if(scenario==='reused-id')rows[0].id='old';
        if(scenario==='duplicate-id')rows[1].id=rows[0].id;
        const otherRead={...other,status:scenario==='derived-change'?'OVERDUE':'DUE'};
        ctx.installments=[...rows,...(scenario==='other-plan-lost'?[]:[otherRead])];
        ctx.installmentsBySale={a:scenario==='stale-index'?[old]:rows,b:[otherRead]};
        ctx.sales=[{...sale},{...otherSale,amount_cents:scenario==='sale-changed'?501:500}];
        ctx.receipts=scenario==='receipt-lost'?[]:[{...receipt}];
        ctx.balancesBySale={a:{...balance,outstanding_cents:scenario==='balance-changed'?799:800},b:{...otherBalance}};
      }};
    Object.assign(ctx,compile({saveSaleInstallments:async(id,items)=>{
      assert.equal(ctx.busy,true);calls.push([id,items]);
      if(scenario==='ipc-error')throw Error('IPC failed');
    }}));
    if(scenario==='missing-balance')delete ctx.balancesBySale.a;
    if(scenario==='duplicate-receipt')ctx.receipts.push({...receipt});
    if(scenario==='duplicate-plan')ctx.installments.push({...old});
    if(scenario==='bad-index')ctx.installmentsBySale.a=[];
    ctx.startPlanEdit(sale);
    assert.equal(ctx.planEditing,true);
    ctx.planDraft.installments=[{due_date:'2027-03-01',amount_eur:6,notes:' later '},
      {due_date:scenario==='same-date'?'2027-03-01':'2027-02-01',amount_eur:4,notes:null}];
    if(scenario==='busy')ctx.busy=true;
    if(scenario==='loading')ctx.loading=true;
    if(scenario==='blocked')ctx.archiveRecoveryError='blocked';
    if(scenario==='uninitialized')ctx.initialized=false;
    if(scenario==='wrong-section')ctx.section='overview';
    if(scenario==='wrong-sale')ctx.selectedReceiptSale=otherSale;
    if(scenario==='closed')ctx.selectedReceiptSale=null;
    if(scenario==='not-editing')ctx.planEditing=false;
    if(scenario==='stale-context')ctx.csvExportContext++;
    if(scenario==='stale-version')ctx.receiptAttachmentLoadVersion++;
    if(scenario==='stale-receipts')receipt.amount_cents++;
    if(scenario==='stale-plan')old.notes='changed';
    if(scenario==='stale-balance')balance.received_cents++;
    if(scenario==='bad-sum')ctx.planDraft.installments[0].amount_eur=3;
    if(scenario==='bad-date')ctx.planDraft.installments[0].due_date='2027-02-30';
    if(scenario==='long-note')ctx.planDraft.installments[0].notes='x'.repeat(501);
    const pending=ctx.savePlan(sale);
    if(scenario==='double-click')await ctx.savePlan(sale);
    await pending;
    if(blocked.includes(scenario)){assert.equal(calls.length,0);assert.equal(refreshed,0);return;}
    assert.equal(calls.length,1);assert.equal(calls[0][0],'a');assert.equal(refreshed,1);assert.equal(ctx.busy,false);
    assert.equal(calls[0][1][0].notes,'later');
    if(uncertain.includes(scenario)){
      assert.equal(ctx.initialized,false);assert.equal(ctx.notice,'');assert.match(ctx.archiveRecoveryError,/non verificabile/);
      if(scenario==='ipc-error')assert.match(ctx.errorMessage,/IPC failed/);
      if(scenario==='refresh-error')assert.match(ctx.errorMessage,/Refresh failed/);
      if(scenario==='read-error')assert.match(ctx.errorMessage,/Read failed/);
      await ctx.savePlan(sale);assert.equal(calls.length,1);
    }else{
      assert.equal(ctx.initialized,true);assert.equal(ctx.planEditing,false);assert.equal(ctx.notice,'Piano rateale salvato');
      await ctx.savePlan(sale);assert.equal(calls.length,1);
    }
  });
}
for(const scenario of ['normal','duplicate','changed','switched','price-changed','rejected']){
  test('plan generation: '+scenario,async()=>{
    let resolve,reject,calls=0;
    const draft={count:2,first_due:'2027-01-01',installments:[]};
    const ctx={draft,amountCents:1000,generating:false,change:{detectChanges(){}}};
    const generate=new Function('api','MIN_INSTALLMENTS','MAX_INSTALLMENTS','return ({'+extract('generate',editor)+'}).generate')({
      generateInstallmentPlan:()=>{calls++;return new Promise((ok,fail)=>{resolve=ok;reject=fail;});}
    },2,60);
    const pending=generate.call(ctx);
    assert.equal(ctx.generating,true);
    if(scenario==='duplicate')await generate.call(ctx);
    if(scenario==='changed')draft.installments=[{notes:'manual'}];
    if(scenario==='switched')ctx.draft={...draft,installments:[]};
    if(scenario==='price-changed')ctx.amountCents=1100;
    if(scenario==='rejected')reject(Error('synthetic'));else resolve([{due_date:'2027-01-01',amount_cents:500}]);
    await pending;
    assert.equal(calls,1);assert.equal(ctx.generating,false);
    if(['normal','duplicate'].includes(scenario))assert.equal(draft.installments[0].amount_eur,5);
    else if(scenario==='changed')assert.equal(draft.installments[0].notes,'manual');
    else assert.equal(draft.installments.length,0);
  });
}
