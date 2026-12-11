import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAuctionAnalytics } from '../src/app/auction-analytics.ts';
import { parseTelegramLink, parseTelegramStatus } from '../src/app/auction-telegram.ts';

const report=()=>({site:'repertica-auctions',days:7,recordedSince:'2026-12-03',generatedAt:'2026-12-07T12:00:00.000Z',
  views:12,sessions:8,bids:2,activeVisitors:1,sources:[{name:'social',views:12}],
  series:Array.from({length:7},(_,i)=>({date:`2026-12-0${i+1}`,views:i,sessions:1,bids:0}))});

test('analytics validates the server period, daily sequence and non-negative counts',()=>{
  const parsed=parseAuctionAnalytics(report(),7);
  assert.equal(parsed.views,12); assert.equal(parsed.series.length,7); assert.equal(parsed.recordedSince,'2026-12-03');
  for (const bad of [{days:30},{views:-1},{activeVisitors:1.5},{site:'another-service'},
    {series:report().series.map((row,i)=>i===1?{...row,date:'2026-12-01'}:row)},
    {sources:[{name:'untrusted',views:2}]}]) assert.throws(()=>parseAuctionAnalytics({...report(),...bad},7),/invalid_response/);
});

test('Telegram pairing accepts only a safe bot link and a valid two-step confirmation',()=>{
  const link=parseTelegramLink({url:'https://t.me/ReperticaBot?start=abc_123-X',expiresAt:1800000000000});
  assert.equal(link.url,'https://t.me/ReperticaBot?start=abc_123-X');
  for (const url of ['https://t.me.evil.test/ReperticaBot?start=abc','http://t.me/ReperticaBot?start=abc',
    'https://t.me/ReperticaBot?start=abc&next=evil','javascript:alert(1)']) assert.throws(()=>parseTelegramLink({url,expiresAt:1}),/invalid_response/);
  const pending={confirmationId:'a'.repeat(32),chatLabel:'Artist',verificationCode:'001234',expiresAt:1800000000000};
  assert.deepEqual(parseTelegramStatus({linked:false,available:true,pending}).pending,pending);
  assert.deepEqual(parseTelegramStatus({linked:true,pending:null}),{linked:true,available:true,pending:null});
  assert.throws(()=>parseTelegramStatus({linked:true,pending}),/invalid_response/);
  assert.throws(()=>parseTelegramStatus({linked:false,pending:{...pending,verificationCode:'abc'}}),/invalid_response/);
});
