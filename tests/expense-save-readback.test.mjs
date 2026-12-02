import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const template = readFileSync(new URL('../src/app/app.component.html', import.meta.url), 'utf8');
const compile = api => {
  const match = source.match(/  async saveExpense\(\): Promise<void> \{[\s\S]*?\n  \}/);
  assert.ok(match);
  const method = match[0].replace(': Promise<void>', '').replace(': ExpenseInput', '').replace(': Expense | undefined', '');
  return new Function('api', 'return ({' + method + '})')(api).saveExpense;
};
const base = {id:'old',expense_date:'2026-12-01',category:'custom',description:'Paint',
  amount_cents:1234,fund:'f',supplier:null,purchase_url:null,notes:null,created_at:'created',updated_at:'updated'};
for (const scenario of ['new','edit','legacy-category','duplicate-click','busy','loading','uninitialized','blocked','closed','stale-view','stale-edit','missing-edit',
  'fractional-cent','zero','too-large','bad-date','empty-description','bad-url','bad-fund','long-notes',
  'ipc-error','refresh-error','refresh-rejected','wrong-id','wrong-value','missing-readback','duplicate-readback','changed-readback','old-id','changed-created']) {
  test('expense save: ' + scenario, async () => {
    const editing = ['edit','stale-edit','missing-edit','wrong-id','changed-created'].includes(scenario);
    const old = {...base};
    const draft = {id:editing ? old.id : undefined,expense_date:old.expense_date,category:old.category,
      description:'  Canvas  ',amount_eur:12.34,fund:'f',supplier:'  Shop  ',purchase_url:'  https://example.invalid  ',notes:'  '};
    const ctx = {busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
      archiveRecoveryError:scenario==='blocked'?'blocked':'',expenseDialog:scenario!=='closed',
      expenseDialogContext:1,csvExportContext:scenario==='stale-view'?2:1,expenseEditSnapshot:editing?JSON.stringify(old):null,
      expenseDraft:draft,expenses:[old],allocationPlan:{parts:[{id:'f',pays_expenses:true}]},notice:'',errorMessage:'',
      tr:String,error:String,change:{detectChanges(){}}};
    if(scenario==='stale-edit')old.description='Changed';
    if(scenario==='missing-edit')ctx.expenses=[];
    if(scenario==='fractional-cent')draft.amount_eur=0.011;
    if(scenario==='zero')draft.amount_eur=0;
    if(scenario==='too-large')draft.amount_eur=1000000000.01;
    if(scenario==='bad-date')draft.expense_date='2026-02-30';
    if(scenario==='empty-description')draft.description='  ';
    if(scenario==='bad-url')draft.purchase_url='file:///tmp/private';
    if(scenario==='bad-fund')draft.fund='missing';
    if(scenario==='long-notes')draft.notes='x'.repeat(20001);
    let writes=0,reads=0,release,stored;
    const api={saveExpense:async input=>{
      writes++;assert.equal(ctx.busy,true);assert.equal(input.amount_cents,1234);
      assert.equal(input.description,'Canvas');assert.equal(input.supplier,'Shop');assert.equal(input.notes,null);
      assert.equal(input.purchase_url,'https://example.invalid');assert.equal(input.category,'custom');
      stored={...input,id:editing?'old':'new',created_at:editing?'created':'new-created',updated_at:'now'};
      if(scenario==='duplicate-click')await new Promise(r=>{release=r;});
      if(scenario==='ipc-error')throw Error('IPC lost');
      if(scenario==='wrong-id')return {...stored,id:'unexpected'};
      if(scenario==='old-id')return {...stored,id:'old'};
      if(scenario==='wrong-value')return {...stored,amount_cents:42};
      if(scenario==='changed-created')stored.created_at='incorrect';
      return {...stored};
    }};
    ctx.refresh=async()=>{reads++;assert.equal(ctx.busy,true);
      if(scenario==='refresh-error'){ctx.errorMessage='Read failed';return;}
      if(scenario==='refresh-rejected')throw Error('Read failed');
      ctx.expenses=editing?[stored]:[old,stored];
      if(scenario==='missing-readback')ctx.expenses=[old];
      if(scenario==='duplicate-readback')ctx.expenses.push({...stored});
      if(scenario==='changed-readback')ctx.expenses[ctx.expenses.length-1]={...stored,supplier:'other'};
    };
    ctx.saveExpense=compile(api);
    const pending=ctx.saveExpense();
    if(scenario==='duplicate-click'){await ctx.saveExpense();assert.equal(writes,1);release();}
    await pending;
    const success=['new','edit','legacy-category','duplicate-click'].includes(scenario);
    const rejected=['busy','loading','uninitialized','blocked','closed','stale-view','stale-edit','missing-edit',
      'fractional-cent','zero','too-large','bad-date','empty-description','bad-url','bad-fund','long-notes'].includes(scenario);
    assert.equal(writes,rejected?0:1);assert.equal(reads,rejected?0:1);
    assert.equal(ctx.busy,scenario==='busy');assert.equal(ctx.notice,success?'Salva spesa':'');
    if(success){assert.equal(ctx.expenseDialog,false);assert.equal(ctx.expenseEditSnapshot,null);}
    if(!success&&!rejected){assert.equal(ctx.initialized,false);assert.match(ctx.archiveRecoveryError,/non verificabile/);
      assert.equal(ctx.expenseDialog,true);await ctx.saveExpense();assert.equal(writes,1);}
  });
}
test('expense dialog locks all editable controls and dismiss actions during IPC',()=>{
  const dialog=template.match(/<div class="overlay" \*ngIf="expenseDialog"[\s\S]*?(?=\n<div class="print-only")/)[0];
  const fields=[...dialog.matchAll(/<(?:input|select|textarea)\b[^>]*\[\(ngModel\)\]="expenseDraft\.[^"]+"[^>]*>/g)];
  assert.equal(fields.length,8);
  for(const field of fields)assert.match(field[0],/\[disabled\]="busy"/);
  const close=[...dialog.matchAll(/<button[^>]*\(click\)="expenseDialog=false"[^>]*>/g)];
  assert.equal(close.length,2);
  for(const button of close)assert.match(button[0],/\[disabled\]="busy"/);
});
