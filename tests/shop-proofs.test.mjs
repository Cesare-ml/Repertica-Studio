import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { proofAt, proofCount } from '../src/app/shop-proofs.ts';

const [paid]=JSON.parse(readFileSync(new URL('./fixtures/shop-paid.json',import.meta.url),'utf8')).events;
const [original,print,object]=paid.lines;
const id=paid.orderId;

test('sample documents are bound to a recorded test order and never cover objects',()=>{
  assert.equal(proofCount(paid,id),3);
  assert.equal(proofCount(paid,'another'),0);
  assert.equal(proofCount({...paid,reference:id},id),0);
  assert.equal(proofCount({...paid,lines:[object]},id),0);
  assert.equal(proofAt(paid,'another',1),null);
  for (const index of [0,-1,1.5,4,NaN,Infinity]) assert.equal(proofAt(paid,id,index),null);
  const work=proofAt(paid,id,1);
  assert.equal(work.publicId,original.studioOriginal.id);
  assert.equal(work.copy,null);
  assert.match(work.serial,/^TEST-.*\/O$/);
  assert.equal(proofAt(paid,id,2).copy,'1/3');
  assert.equal(proofAt(paid,id,3).copy,'2/3');
  assert.doesNotMatch(JSON.stringify(work),/collector|amount|fee|contact/i);
});

test('the actual assigned copy drives a stable, distinct code regardless of line order',()=>{
  const sparse={...print,numbers:[2,17],editionSize:20};
  const second={...sparse,sku:'ED-ALT'};
  const order={...paid,lines:[object,sparse,original,second]};
  const sample=proofAt(order,id,2);
  assert.equal(sample.copy,'17/20');
  assert.equal(sample.publicId,print.studioSource.id);
  assert.equal(sample.revision,print.studioSource.revision);
  assert.equal(sample.serial,proofAt({...order,lines:[original,sparse]},id,3).serial);
  assert.equal(new Set(Array.from({length:5},(_,i)=>proofAt(order,id,i+1).serial)).size,5);
  const other='00000000-0000-4000-8000-000000000002';
  assert.notEqual(sample.serial,proofAt({...order,orderId:other,reference:'TEST-'+other},other,2).serial);
});

test('the last numbered print can be selected directly at the maximum cart size',()=>{
  const numbers=Array.from({length:999},(_,i)=>i+1);
  const lines=Array.from({length:30},(_,i)=>({...print,sku:'ED-'+i,numbers,qty:999,editionSize:999,unit:1}));
  const order={...paid,lines,subtotal:29970,total:29970+paid.shipping};
  assert.equal(proofCount(order,id),29970);
  const last=proofAt(order,id,29970);
  assert.equal(last.sku,'ED-29');
  assert.equal(last.copy,'999/999');
  assert.equal(proofAt(order,id,29971),null);
});
