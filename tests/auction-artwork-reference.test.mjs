import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artworkReferenceRequest, referenceReviewIsCurrent } from '../src/app/auction-artwork-reference.ts';
import { translate } from '../src/app/i18n.ts';

const id='185498c2-5d44-41cf-b4a3-4f652de9e1d7';
const review={tenantId:'tenant-a',auctionId:'lot-1',version:7,artworkId:'legacy:17',code:'A-17',title:'Opera'};
const current=()=>({tenantId:'tenant-a',selectedArtworkId:'legacy:17',canPublish:true,
  artwork:{id:'legacy:17',code:'A-17',title:'Opera'},
  auction:{auctionId:'lot-1',tenantId:'tenant-a',version:7,state:'live',test:false,artworkReferenceBound:false}});

test('the confirmed reference sends opaque UUID and optional Online ID, never the legacy key', () => {
  const body=artworkReferenceRequest(7,'legacy:17',{localId:id,onlineId:'42'});
  assert.deepEqual(body,{expectedVersion:7,localArtworkId:id,studioArtworkId:'42'});
  assert.doesNotMatch(JSON.stringify(body),/legacy:17/);
  assert.deepEqual(artworkReferenceRequest(0,'legacy:17',{localId:id,onlineId:null}),{expectedVersion:0,localArtworkId:id});
  assert.throws(()=>artworkReferenceRequest(-1,'legacy:17',{localId:id,onlineId:null}),/invalid_response/);
  assert.throws(()=>artworkReferenceRequest(1,'legacy:17',{localId:'../../x',onlineId:null}),/archive_unavailable/);
  assert.throws(()=>artworkReferenceRequest(1,'legacy:17',{localId:id,onlineId:'-1'}),/archive_unavailable/);
});

test('association, confirmation and conflict messages are translated in all interface languages', () => {
  const keys=['Collega questa asta a un’opera','Collega opera',
    'Scegli la scheda corrispondente nell’archivio. Il collegamento servirà a impedire aste sovrapposte sulla stessa opera.',
    'Controlla attentamente: il collegamento non può essere modificato dopo la conferma.',
    'Collegare questa asta all’opera selezionata? Il collegamento non potrà essere modificato dopo la conferma.',
    'Opera collegata all’asta.','Questa asta è già collegata a un’opera. Aggiorna i dati.',
    'Questa opera ha già un’asta programmata o in corso nello stesso periodo.','L’asta non è più attiva: aggiorna i dati.'];
  for(const lang of ['en','es','fr','de']) for(const key of keys) {
    assert.ok(translate(key,lang).length>0);
    assert.notEqual(translate(key,lang),key,`${lang}: ${key}`);
  }
});

test('a reviewed reference becomes stale if account, auction, version, status or selected work changes', () => {
  assert.equal(referenceReviewIsCurrent(review,current()),true);
  const bad=[
    {...current(),tenantId:'another'}, {...current(),canPublish:false}, {...current(),selectedArtworkId:'another'},
    {...current(),artwork:{...current().artwork,title:'Changed'}}, {...current(),artwork:null},
    {...current(),auction:{...current().auction,tenantId:'another'}}, {...current(),auction:{...current().auction,auctionId:'other'}},
    {...current(),auction:{...current().auction,version:8}}, {...current(),auction:{...current().auction,state:'ended'}},
    {...current(),auction:{...current().auction,test:true}}, {...current(),auction:{...current().auction,artworkReferenceBound:true}},
    {...current(),auction:{...current().auction,artworkReferenceBound:null}},
  ];
  for(const item of bad) assert.equal(referenceReviewIsCurrent(review,item),false);
});
