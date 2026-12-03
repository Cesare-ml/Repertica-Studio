import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canDeclareFictionalTest, fictionalTestRequest } from '../src/app/auction-fictional-test.ts';
import { referenceReviewIsCurrent } from '../src/app/auction-artwork-reference.ts';
import { translate } from '../src/app/i18n.ts';

const auction={auctionId:'test-1',tenantId:'artist-a',version:7,state:'live',test:true,artworkReferenceBound:false,fictionalTestDeclared:false};
test('only an authorized owner/editor sees a declaration for an active, unbound, undeclared test',()=>{
  assert.equal(canDeclareFictionalTest(auction,'artist-a',true,true),true);
  for (const [a,tenant,publish,capability] of [
    [auction,'artist-a',true,false],[auction,'artist-a',true,null],[auction,'artist-a',false,true],
    [auction,'other',true,true],[{...auction,test:false},'artist-a',true,true],
    [{...auction,state:'ended'},'artist-a',true,true],[{...auction,artworkReferenceBound:true},'artist-a',true,true],
    [{...auction,artworkReferenceBound:null},'artist-a',true,true],[{...auction,fictionalTestDeclared:true},'artist-a',true,true],
    [{...auction,fictionalTestDeclared:null},'artist-a',true,true],
  ]) assert.equal(canDeclareFictionalTest(a,tenant,publish,capability),false);
  assert.deepEqual(fictionalTestRequest(7),{expectedVersion:7,confirmedFictional:true});
  assert.throws(()=>fictionalTestRequest(-1),/invalid_response/);
});

test('a test representing a real artwork can only be associated with permission and before declaration',()=>{
  const review={tenantId:'artist-a',auctionId:'test-1',version:7,artworkId:'id',code:'X',title:'Real'};
  const current={tenantId:'artist-a',selectedArtworkId:'id',canPublish:true,testCapability:true,artwork:{id:'id',code:'X',title:'Real'},auction};
  assert.equal(referenceReviewIsCurrent(review,current),true);
  assert.equal(referenceReviewIsCurrent(review,{...current,testCapability:false}),false);
  assert.equal(referenceReviewIsCurrent(review,{...current,auction:{...auction,fictionalTestDeclared:true}}),false);
});

test('the irreversible declaration and real bid/email warning are translated',()=>{
  for(const key of ['Dichiara prova fittizia',
    'Usa questa scelta solo se la prova non rappresenta alcuna opera reale. Le offerte e le email possono funzionare davvero.',
    'La dichiarazione è definitiva. Se la prova rappresenta un’opera reale, collega invece la relativa scheda.',
    'Confermi che questa prova è interamente fittizia e non rappresenta alcuna opera reale? La dichiarazione è definitiva.',
    'L’esito non è ancora verificato: usa l’account e il profilo originali per riprovare. Se il permesso per le prove è stato revocato, chiedi al gestore di ripristinarlo. La richiesta rimane conservata.',
    'Prova fittizia dichiarata.'])
    for(const lang of ['en','es','fr','de']) assert.notEqual(translate(key,lang),key,`${lang}: ${key}`);
});
