import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { importHistory } from '../tools/import-auction-history.mjs';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA user_version=22;
    CREATE TABLE artworks(id TEXT PRIMARY KEY);
    CREATE TABLE imported_artwork_details(artwork_id TEXT,source TEXT,source_owner TEXT,source_id TEXT);
    CREATE TABLE imported_auction_history(source TEXT,source_owner TEXT,source_id TEXT,artwork_id TEXT REFERENCES artworks(id) ON DELETE SET NULL,payload_json TEXT,payload_sha256 TEXT,imported_at TEXT,PRIMARY KEY(source,source_owner,source_id));
    INSERT INTO artworks VALUES('a'); INSERT INTO imported_artwork_details VALUES('a','gestionale-opere','1','20');`);
  const item={auction:{id:3,id_utente_proprietario:1,id_opera:20,remote_auction_id:'auction-3',stato:'OPEN'},snapshot:{payload:{title:'Opera'}},
    participants:[{id:5,email_normalizzata:'example@example.test'}],participant_links:[],bids:[{id:7,id_partecipante:5,stato:'INVALIDATED'}],events:[{id:9}],results:[],audit:[]};
  const data={format:'gestionale-auction-history-v1',owner:1,auctions:[item],observations:{3:{remote_id:'auction-3',status:'closed'}}};
  const manifest={format:data.format,owner:1,exported_at:'2026-11-28T12:00:00Z',counts:{auctions:1,participants:1,bids:1,events:1,results:0,audit:0,participant_links:0}};
  return {db,data,manifest};
}
test('historical data, remote observation and original contact survive; retry is idempotent',()=>{
  const {db,data,manifest}=fixture();
  assert.equal(importHistory(db,data,manifest,{dryRun:true}).inserted,1);
  assert.equal(db.prepare('SELECT count(*) n FROM imported_auction_history').get().n,0);
  assert.equal(importHistory(db,data,manifest).inserted,1);
  const row=db.prepare('SELECT * FROM imported_auction_history').get(),payload=JSON.parse(row.payload_json);
  assert.equal(row.artwork_id,'a'); assert.equal(payload.auction.stato,'OPEN'); assert.equal(payload.observation.status,'closed');
  assert.equal(payload.participants[0].email_normalizzata,'example@example.test'); assert.equal(payload.bids[0].stato,'INVALIDATED');
  assert.equal(importHistory(db,data,manifest).unchanged,1); db.close();
});
test('an unmatched work, duplicate identity or altered prior import rolls back all writes',()=>{
  const {db,data,manifest}=fixture();
  const second=structuredClone(data.auctions[0]);second.auction.id=4;second.auction.id_opera=99;data.auctions.push(second);
  for(const k of ['auctions','participants','bids','events'])manifest.counts[k]=2;
  assert.throws(()=>importHistory(db,data,manifest),/Opera non trovata/);
  assert.equal(db.prepare('SELECT count(*) n FROM imported_auction_history').get().n,0);
  data.auctions.pop();for(const k of ['auctions','participants','bids','events'])manifest.counts[k]=1;
  importHistory(db,data,manifest);data.auctions[0].bids[0].stato='VALID';
  assert.throws(()=>importHistory(db,data,manifest),/già presente/);
  assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM imported_auction_history').get().payload_json).bids[0].stato,'INVALIDATED');db.close();
});
