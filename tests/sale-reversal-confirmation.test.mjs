import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const handler = source.match(/  async deleteSale\(sale: Sale\): Promise<void> \{[\s\S]*?\n  \}/)?.[0];
assert.ok(handler);
const compile = api => new Function('confirmed', 'api',
  'return ({' + handler.replace('sale: Sale', 'sale').replace(': Promise<void>', '')
    .replace(': readonly { id: string }[]', '').replace(': readonly unknown[]', '')
    .replace(': readonly Installment[]', '') + '})'
)(confirmed, api).deleteSale;

const blocked = ['busy','loading','uninitialized','wrong-section','modal-open','sale-dialog','missing-sale','existing-receipt',
  'recovery','duplicate-sale','duplicate-artwork','duplicate-collector','duplicate-plan','duplicate-receipt','duplicate-certificate',
  'missing-artwork','missing-collector','wrong-status','wrong-balance','missing-balance','other-sale-same-artwork'];
const stale = ['cancel','reject','section-change','section-return','modal-change','refresh-sales','refresh-receipts',
  'sale-mutation','sale-removed','receipt-added','plan-mutated','artwork-mutated','collector-mutated','certificate-mutated','balance-mutated','receipt-version'];
const uncertain = ['ipc-error','refresh-error','read-error','same-arrays','sale-retained','artwork-retained','wrong-revision',
  'artwork-mutated-after','artwork-missing-after','duplicate-artwork-after','collector-missing-after','certificate-missing-after',
  'other-sale-missing','other-artwork-missing','other-plan-missing','plan-retained','receipt-missing-after','balance-retained'];
for (const scenario of ['accept','duplicate', ...blocked,...stale,...uncertain]) {
  test('sale reversal: '+scenario, async () => {
    const sale = {id:'sale',artwork_id:'art',collector_id:'collector',artwork_title:'Fixture',amount_cents:500};
    const otherSale = {id:'other',artwork_id:'art2',collector_id:'collector',amount_cents:100};
    const art = {id:'art',status:'sold',updated_at:'old',title:'Fixture'};
    const otherArt = {id:'art2',status:'sold',updated_at:'other'};
    const collector = {id:'collector',name:'Fixture collector'};
    const plan = {id:'plan',sale_id:'sale',position:1,amount_cents:500,notes:null};
    const otherPlan = {id:'plan2',sale_id:'other',position:1,amount_cents:100,notes:null};
    const receipt = {id:'receipt',sale_id:'other',amount_cents:100};
    const cert = {id:'cert',artwork_id:'art',snapshot_json:'immutable'};
    const balance = {sale_id:'sale',sale_cents:500,received_cents:0,outstanding_cents:500};
    const calls = []; let answer, reject, prompts=0, refreshed=0;
    const ctx = {
      busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
      section:scenario==='wrong-section'?'overview':'sales',saleDialog:scenario==='sale-dialog',
      archiveRecoveryError:scenario==='recovery'?'blocked':'',selectedReceiptSale:scenario==='modal-open'?sale:null,
      csvExportContext:1,receiptAttachmentLoadVersion:1,sales:[sale,otherSale],artworks:[art,otherArt],collectors:[collector],
      receipts:[receipt],certificates:[cert],installments:[plan,otherPlan],installmentsBySale:{sale:[plan],other:[otherPlan]},
      balancesBySale:{sale:balance},notice:'',errorMessage:'',change:{detectChanges(){}},tr:k=>k,error:e=>String(e),
      refresh:async()=>{
        assert.equal(ctx.busy,true); refreshed++;
        assert.equal(ctx.notice,'');
        if(scenario==='refresh-error')throw Error('refresh error');
        if(scenario==='read-error'){ctx.errorMessage='read error';return;}
        if(scenario==='same-arrays')return;
        ctx.sales=scenario==='sale-retained'?[sale,otherSale]:scenario==='other-sale-missing'?[]:[{...otherSale}];
        const updated={...art,status:scenario==='artwork-retained'?'sold':'available',updated_at:scenario==='wrong-revision'?'old':'new'};
        if(scenario==='artwork-mutated-after')updated.title='changed';
        ctx.artworks=scenario==='artwork-missing-after'?[otherArt]:scenario==='other-artwork-missing'?[updated]:
          scenario==='duplicate-artwork-after'?[updated,updated,otherArt]:[updated,{...otherArt}];
        ctx.collectors=scenario==='collector-missing-after'?[]:[{...collector}];
        ctx.certificates=scenario==='certificate-missing-after'?[]:[{...cert}];
        ctx.receipts=scenario==='receipt-missing-after'?[]:[{...receipt}];
        ctx.installments=scenario==='plan-retained'?[plan,otherPlan]:scenario==='other-plan-missing'?[]:[{...otherPlan}];
        if(scenario!=='balance-retained')ctx.balancesBySale={};
      }
    };
    if(scenario==='missing-sale')ctx.sales=[otherSale];
    if(scenario==='existing-receipt')ctx.receipts.push({id:'target-receipt',sale_id:'sale'});
    if(scenario==='duplicate-sale')ctx.sales.push({...sale});
    if(scenario==='duplicate-artwork')ctx.artworks.push({...art});
    if(scenario==='duplicate-collector')ctx.collectors.push({...collector});
    if(scenario==='duplicate-plan')ctx.installments.push({...plan});
    if(scenario==='duplicate-receipt')ctx.receipts.push({...receipt});
    if(scenario==='duplicate-certificate')ctx.certificates.push({...cert});
    if(scenario==='missing-artwork')ctx.artworks=[otherArt];
    if(scenario==='missing-collector')ctx.collectors=[];
    if(scenario==='wrong-status')art.status='available';
    if(scenario==='wrong-balance')balance.received_cents=1;
    if(scenario==='missing-balance')ctx.balancesBySale={};
    if(scenario==='other-sale-same-artwork')otherSale.artwork_id='art';
    globalThis.window={confirm:message=>{assert.match(message,/Fixture/);prompts++;return new Promise((ok,no)=>{answer=ok;reject=no;});}};
    ctx.deleteSale=compile({deleteSale:async id=>{assert.equal(ctx.busy,true);calls.push(id);if(scenario==='ipc-error')throw Error('IPC error');}});
    try{
      const pending=ctx.deleteSale(sale);
      assert.deepEqual(calls,[]);
      if(blocked.includes(scenario)){
        // Resolve an unexpected dialog before failing so baseline regressions never hang.
        if(answer)answer(false);
        await pending;
        assert.equal(prompts,0);
        assert.equal(ctx.busy,scenario==='busy');
        if(scenario==='existing-receipt')assert.match(ctx.errorMessage,/incassi registrati/);
        return;
      }
      assert.equal(prompts,1);assert.equal(ctx.busy,true);
      if(scenario==='duplicate'){await ctx.deleteSale(sale);assert.equal(prompts,1);}
      if(scenario==='section-change')ctx.section='overview';
      if(scenario==='section-return'){ctx.section='overview';ctx.csvExportContext++;ctx.section='sales';}
      if(scenario==='modal-change')ctx.selectedReceiptSale=sale;
      if(scenario==='refresh-sales')ctx.sales=[...ctx.sales];
      if(scenario==='refresh-receipts')ctx.receipts=[...ctx.receipts];
      if(scenario==='sale-mutation')sale.amount_cents++;
      if(scenario==='sale-removed')ctx.sales.shift();
      if(scenario==='receipt-added')ctx.receipts.push({id:'new',sale_id:'sale'});
      if(scenario==='plan-mutated')plan.amount_cents++;
      if(scenario==='artwork-mutated')art.title='changed';
      if(scenario==='collector-mutated')collector.name='changed';
      if(scenario==='certificate-mutated')cert.snapshot_json='changed';
      if(scenario==='balance-mutated')balance.received_cents++;
      if(scenario==='receipt-version')ctx.receiptAttachmentLoadVersion++;
      if(scenario==='reject')reject(Error('permission denied'));else answer(scenario!=='cancel');
      await pending;
      const writes=!stale.includes(scenario);
      assert.deepEqual(calls,writes?['sale']:[]);
      assert.equal(refreshed,writes?1:0);
      assert.equal(ctx.busy,false);
      if(uncertain.includes(scenario)){
        assert.equal(ctx.initialized,false);assert.equal(ctx.notice,'');assert.match(ctx.archiveRecoveryError,/non verificabile/);
        if(scenario==='ipc-error')assert.match(ctx.errorMessage,/IPC error/);
        if(scenario==='refresh-error')assert.match(ctx.errorMessage,/refresh error/);
        if(scenario==='read-error')assert.match(ctx.errorMessage,/read error/);
        await ctx.deleteSale(sale);assert.deepEqual(calls,['sale']);
      }else if(writes){assert.equal(ctx.notice,'Vendita eliminata');assert.equal(ctx.initialized,true);}
      else assert.equal(ctx.notice,'');
    }finally{delete globalThis.window;}
  });
}
