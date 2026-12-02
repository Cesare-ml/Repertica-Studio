import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { emptyPayment, paymentToInput, toCents } from '../src/app/payments.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const handler = source.match(/  async saveSale\(\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
assert.ok(handler);
const compile = api => new Function('api', 'paymentToInput', 'toCents',
  'return ({' + handler.replace(': Promise<void>', '').replace(': readonly { id: string }[]', '')
    .replace(': readonly unknown[]', '').replace(': readonly Installment[]', '').replaceAll('input.payment!', 'input.payment') + '})'
)(api, paymentToInput, toCents).saveSale;

const blocked = ['busy','loading','uninitialized','recovery','wrong-section','closed','missing-artwork','missing-collector',
  'sold','existing-sale','duplicate-sale','duplicate-artwork','duplicate-collector','duplicate-receipt','duplicate-plan','duplicate-cert',
  'zero','tiny','bad-tax','bad-shipping','bad-date','long-notes','bad-mode','invalid-advance','bad-method','long-reference','long-plan-note'];
const uncertain = ['ipc-error','refresh-error','read-error','same-arrays','missing-sale','duplicate-new-sale','wrong-collector',
  'wrong-price','wrong-date','wrong-notes','wrong-currency','missing-artwork-after','wrong-status','wrong-revision',
  'changed-artwork','changed-collector','changed-certificate','other-sale-missing','other-receipt-missing','other-plan-missing',
  'missing-receipt','wrong-receipt','missing-plan','wrong-plan','wrong-balance','other-balance-missing'];
for(const scenario of ['unpaid','paid','partial','installments','installments-no-advance','reserved','double-click',...blocked,...uncertain]){
  test('sale creation: '+scenario, async()=>{
    const artwork={id:'a',title:'Fixture',status:scenario==='reserved'?'reserved':'available',updated_at:'old'};
    const otherArtwork={id:'b',title:'Other',status:'sold',updated_at:'old'};
    const collector={id:'c',name:'Collector'};
    const otherSale={id:'s0',artwork_id:'b',collector_id:'c',amount_cents:500};
    const otherReceipt={id:'r0',sale_id:'s0',amount_cents:100};
    const otherPlan={id:'p0',sale_id:'s0',position:1,due_date:'2027-01-01',amount_cents:500,notes:null};
    const certificate={id:'cert',artwork_id:'a',snapshot_json:'immutable'};
    const otherBalance={sale_id:'s0',sale_cents:500,received_cents:100,outstanding_cents:400};
    const payment=emptyPayment('2026-12-02');
    Object.assign(payment,{mode:'INSTALLMENTS',received_eur:2,method:'cash',reference:'  ref  ',
      installments:[{due_date:'2027-02-01',amount_eur:6,notes:'later'},{due_date:'2027-01-01',amount_eur:4,notes:null}]});
    if(['unpaid','reserved','double-click'].includes(scenario))payment.mode='UNPAID';
    if(scenario==='paid')payment.mode='PAID';
    if(scenario==='partial')payment.mode='PARTIAL';
    if(scenario==='installments-no-advance')payment.received_eur=null;
    const draft={artwork_id:'a',collector_id:'c',amount_eur:10,taxes_eur:1,shipping_eur:2,sold_at:'2026-12-02',notes:'  sale notes  '};
    const calls=[];let refreshed=0,input;
    const ctx={busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
      archiveRecoveryError:scenario==='recovery'?'blocked':'',section:scenario==='wrong-section'?'overview':'sales',
      saleDialog:scenario!=='closed',selectedReceiptSale:null,saleDraft:draft,salePayment:payment,
      artworks:[artwork,otherArtwork],collectors:[collector],sales:[otherSale],receipts:[otherReceipt],
      installments:[otherPlan],certificates:[certificate],balancesBySale:{s0:otherBalance},
      notice:'',errorMessage:'',change:{detectChanges(){}},tr:k=>k,error:e=>String(e),
      refresh:async()=>{
        refreshed++;assert.equal(ctx.busy,true);assert.equal(ctx.notice,'');
        if(scenario==='refresh-error')throw Error('refresh error');
        if(scenario==='read-error'){ctx.errorMessage='read error';return;}
        if(scenario==='same-arrays')return;
        const sale={id:'s1',artwork_id:'a',collector_id:'c',amount_cents:1000,currency:'EUR',sold_at:draft.sold_at,
          notes:'sale notes',artwork_title:'Fixture',collector_name:'Collector',created_at:'new'};
        if(scenario==='wrong-collector')sale.collector_id='other';
        if(scenario==='wrong-price')sale.amount_cents++;
        if(scenario==='wrong-date')sale.sold_at='2026-12-01';
        if(scenario==='wrong-notes')sale.notes=null;
        if(scenario==='wrong-currency')sale.currency='USD';
        ctx.sales=[...(scenario==='other-sale-missing'?[]:[{...otherSale}]),...(scenario==='missing-sale'?[]:[sale])];
        if(scenario==='duplicate-new-sale')ctx.sales.push({...sale,id:'s2'});
        const updated={...artwork,status:scenario==='wrong-status'?'available':'sold',updated_at:scenario==='wrong-revision'?'old':'new'};
        if(scenario==='changed-artwork')updated.title='changed';
        ctx.artworks=[{...otherArtwork},...(scenario==='missing-artwork-after'?[]:[updated])];
        ctx.collectors=[{...collector,name:scenario==='changed-collector'?'changed':collector.name}];
        ctx.certificates=[{...certificate,snapshot_json:scenario==='changed-certificate'?'changed':certificate.snapshot_json}];
        const p=input.payment,n=p?.received_cents??0;
        ctx.receipts=scenario==='other-receipt-missing'?[]:[{...otherReceipt}];
        if(n && scenario!=='missing-receipt')ctx.receipts.push({id:'r1',sale_id:'s1',amount_cents:scenario==='wrong-receipt'?n+1:n,
          received_at:p.received_at,method:p.method,reference:p.reference,notes:null,created_at:'new'});
        ctx.installments=scenario==='other-plan-missing'?[]:[{...otherPlan}];
        if(scenario!=='missing-plan')ctx.installments.push(...[...(p?.installments??[])].sort((a,b)=>a.due_date.localeCompare(b.due_date))
          .map((row,i)=>({...row,id:'p'+(i+1),sale_id:'s1',position:i+1,amount_cents:scenario==='wrong-plan'?row.amount_cents+1:row.amount_cents})));
        ctx.balancesBySale={...(scenario==='other-balance-missing'?{}:{s0:{...otherBalance}}),
          s1:{sale_id:'s1',sale_cents:1000,received_cents:n,outstanding_cents:1000-n+(scenario==='wrong-balance'?1:0)}};
      }};
    if(scenario==='missing-artwork')ctx.artworks=[otherArtwork];
    if(scenario==='missing-collector')ctx.collectors=[];
    if(scenario==='sold')artwork.status='sold';
    if(scenario==='existing-sale')otherSale.artwork_id='a';
    for(const [name,items] of [['sale',ctx.sales],['artwork',ctx.artworks],['collector',ctx.collectors],['receipt',ctx.receipts],['plan',ctx.installments],['cert',ctx.certificates]])
      if(scenario==='duplicate-'+name)items.push({...items[0]});
    if(scenario==='zero')draft.amount_eur=0;
    if(scenario==='tiny')draft.amount_eur=0.001;
    if(scenario==='bad-tax')draft.taxes_eur=-1;
    if(scenario==='bad-shipping')draft.shipping_eur=11;
    if(scenario==='bad-date')draft.sold_at='2026-02-30';
    if(scenario==='long-notes')draft.notes='x'.repeat(15001);
    if(scenario==='bad-mode')payment.mode='other';
    if(scenario==='invalid-advance')payment.received_eur=11;
    if(scenario==='bad-method')payment.method='invalid';
    if(scenario==='long-reference')payment.reference='x'.repeat(201);
    if(scenario==='long-plan-note')payment.installments[0].notes='x'.repeat(501);
    ctx.saveSale=compile({recordSale:async value=>{calls.push(value);input=value;assert.equal(ctx.busy,true);
      assert.equal(ctx.notice,'');if(scenario==='ipc-error')throw Error('IPC error');}});
    const pending=ctx.saveSale();
    if(scenario==='double-click')await ctx.saveSale();
    await pending;
    if(blocked.includes(scenario)){assert.equal(calls.length,0);assert.equal(refreshed,0);assert.equal(ctx.busy,scenario==='busy');return;}
    assert.equal(calls.length,1);assert.equal(refreshed,1);assert.equal(ctx.busy,false);
    assert.equal(input.tax_cents,100);assert.equal(input.shipping_cents,200);assert.equal(input.notes,'sale notes');
    if(uncertain.includes(scenario)){
      assert.equal(ctx.initialized,false);assert.equal(ctx.notice,'');assert.match(ctx.archiveRecoveryError,/non verificabile/);
      if(scenario==='ipc-error')assert.match(ctx.errorMessage,/IPC error/);
      if(scenario==='refresh-error')assert.match(ctx.errorMessage,/refresh error/);
      if(scenario==='read-error')assert.match(ctx.errorMessage,/read error/);
      await ctx.saveSale();assert.equal(calls.length,1);
    }else{assert.equal(ctx.initialized,true);assert.equal(ctx.saleDialog,false);assert.match(ctx.notice,/Vendita registrata/);}
  });
}
