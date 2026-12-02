// Offline importer: close Desktop first; take a verified backup before the real import.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const hash=(data)=>createHash('sha256').update(data).digest('hex');
export function importHistory(db, data, manifest, {dryRun=false}={}) {
  if (data.format !== 'gestionale-auction-history-v1' || manifest.format !== data.format || data.owner !== manifest.owner || !Array.isArray(data.auctions)) throw Error('Formato non valido');
  const n=(key)=>data.auctions.reduce((sum,x)=>sum+(Array.isArray(x[key])?x[key].length:0),0);
  for(const [key,total] of Object.entries({auctions:data.auctions.length,participants:n('participants'),bids:n('bids'),events:n('events'),results:n('results'),audit:n('audit'),participant_links:n('participant_links')}))
    if(manifest.counts?.[key]!==total)throw Error(`Conteggio non valido: ${key}`);
  if(db.prepare('PRAGMA user_version').get().user_version!==22)throw Error('Versione archivio non compatibile');
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Archivio non integro');
  db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
  try {
    const find=db.prepare('SELECT artwork_id FROM imported_artwork_details WHERE source=? AND source_owner=? AND source_id=?');
    const previous=db.prepare('SELECT artwork_id,payload_sha256,payload_json FROM imported_auction_history WHERE source=? AND source_owner=? AND source_id=?');
    const insert=db.prepare('INSERT INTO imported_auction_history(source,source_owner,source_id,artwork_id,payload_json,payload_sha256,imported_at) VALUES(?,?,?,?,?,?,?)');
    const ids=new Set();let inserted=0,unchanged=0;
    for(const item of data.auctions){
      const a=item.auction;
      if(!a||a.id_utente_proprietario!==data.owner||!Number.isSafeInteger(a.id)||!Number.isSafeInteger(a.id_opera)||ids.has(a.id))throw Error('Identità asta non valida');
      ids.add(a.id);
      const matches=find.all('gestionale-opere',String(data.owner),String(a.id_opera));
      if(matches.length!==1)throw Error(`Opera non trovata o ambigua per asta ${a.id}`);
      const source='gestionale-opere',owner=String(data.owner),id=String(a.id),artwork=matches[0].artwork_id;
      const obs=data.observations?.[id]??null;
      if(obs && obs.remote_id!==a.remote_auction_id)throw Error(`Verifica remota incompatibile per asta ${id}`);
      const payload=JSON.stringify({...item,observation:obs}); const digest=hash(payload);
      const existing=previous.get(source,owner,id);
      if(existing){if(existing.artwork_id!==artwork||existing.payload_sha256!==digest||existing.payload_json!==payload)throw Error(`Asta ${id} già presente con dati diversi`);unchanged++;continue;}
      if(insert.run(source,owner,id,artwork,payload,digest,manifest.exported_at).changes!==1)throw Error(`Impossibile importare asta ${id}`);
      const saved=previous.get(source,owner,id);
      if(!saved||saved.artwork_id!==artwork||saved.payload_sha256!==digest||saved.payload_json!==payload)throw Error(`Verifica scrittura fallita per asta ${id}`);
      inserted++;
    }
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Collegamenti non validi');
    db.exec(dryRun?'ROLLBACK':'COMMIT');
    return {inserted,unchanged,dryRun,counts:manifest.counts};
  } catch(error) {try{db.exec('ROLLBACK')}catch{} throw error;}
}
export function readPackage(folder){
  const raw=readFileSync(path.join(folder,'history.json'));const manifest=JSON.parse(readFileSync(path.join(folder,'manifest.json'),'utf8'));
  if(manifest.bytes!==raw.length||manifest.sha256!==hash(raw))throw Error('Hash pacchetto non valido');
  return {data:JSON.parse(raw.toString('utf8')),manifest};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const [folder,dbPath,mode]=process.argv.slice(2);
  if(!folder||!dbPath||!['--dry-run','--apply'].includes(mode))throw Error('Uso: node --experimental-sqlite tools/import-auction-history.mjs <pacchetto> <database> --dry-run|--apply');
  const {data,manifest}=readPackage(folder);const db=new DatabaseSync(dbPath);
  try{console.log(JSON.stringify(importHistory(db,data,manifest,{dryRun:mode==='--dry-run'})));}finally{db.close();}
}
