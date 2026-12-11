import test from 'node:test';
import assert from 'node:assert/strict';
import { auctionVideoUrl, deliveryTerms, newDeliveryDraft } from '../src/app/auction-public-details.ts';
import { loadDrafts, saveDraft } from '../src/app/auction-drafts.ts';
import { newAuctionDraft, preparePreview, reviewRows } from '../src/app/auction-preview.ts';
import { newAuctionTranslations } from '../src/app/auction-translations.ts';

const now = Date.parse('2027-03-01T00:00:00.000Z');
const base = () => ({ ...newAuctionDraft({ id:'work', title:'Opera', status:'available' }),
  startsAt:'2027-03-04T10:00:00.000Z', endsAt:'2027-03-06T10:00:00.000Z', startingAmount:50000,
  minimumIncrementAmount:1000, artistEmail:'artist@example.test' });
const prepare = d => preparePreview(d, 'tenant-a', 'preview-0123456789', now);

test('only valid YouTube links become the canonical public video', () => {
  for (const link of ['youtu.be/abcdefghijk?t=42', 'https://www.youtube.com/watch?v=abcdefghijk&list=private', 'https://www.youtube.com/shorts/abcdefghijk'])
    assert.equal(auctionVideoUrl(link), 'https://www.youtube.com/watch?v=abcdefghijk');
  for (const link of ['https://youtube.com.evil.test/watch?v=abcdefghijk', 'https://u:p@youtube.com/watch?v=abcdefghijk', 'javascript:alert(1)', 'https://youtu.be/short'])
    assert.throws(() => auctionVideoUrl(link), /invalid_video/);
  assert.equal(auctionVideoUrl(''), null);
});

test('shipping, public contact, methods and video survive a draft and appear explicitly in review and the frozen request', () => {
  const delivery = { ...newDeliveryDraft(), mode:'countries', countries:['US','IT','IT'], pickup:true, originCountry:'IT', originCity:'Venezia',
    estimateMin:'25,50', estimateMax:'40', contact:'https://example.test/contact', paymentMethods:['paypal','bank_transfer'], otherPaymentMethods:'Wise' };
  const draft = { ...base(), currency:'GBP', videoUrl:'youtu.be/abcdefghijk?t=1', delivery };
  const data = new Map(), store = {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v)};
  saveDraft(store,draft);
  const saved = loadDrafts(store)[0], body = JSON.parse(prepare(saved).body);
  assert.equal(body.videoUrl, 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.deepEqual(body.terms.shipping, {mode:'countries',countries:['IT','US'],pickup:true});
  assert.deepEqual(body.terms.delivery, {originCountry:'IT',originCity:'Venezia',estimate:{minCents:2550,maxCents:4000},
    contact:'https://example.test/contact',paymentMethods:['bank_transfer','paypal'],otherPaymentMethods:'Wise'});
  const rows = reviewRows(saved,now);
  for (const name of ['videoUrl','shippingMode','shippingCountries','pickup','origin','shippingEstimate','publicContact','paymentMethods'])
    assert.ok(rows.some(row => row.field === name), name);
  assert.equal(saved.currency,'GBP');
});

test('delivery rejects incomplete destinations, unsafe contact and inconsistent estimates before publication', () => {
  const initial = newDeliveryDraft();
  assert.deepEqual(deliveryTerms(initial), {});
  for (const override of [
    {mode:'countries'}, {originCity:'Venezia'}, {originCountry:'XX'}, {contact:'https://user:pass@example.test/'},
    {contact:'http://example.test/'}, {estimateMin:'5'}, {originCountry:'IT', estimateMin:'40', estimateMax:'20'},
    {mode:'countries', countries:['FR'], originCountry:'IT', estimateMin:'10'}, {mode:'none', originCountry:'IT', estimateMin:'10'},
  ]) assert.throws(() => prepare({...base(),delivery:{...initial,...override}}), /invalid_delivery/);
});

test('public translations and localized automatic email are reviewed and published explicitly', () => {
  const localized = newAuctionTranslations();
  localized.sourceLanguage = 'it';
  localized.translations.en = {title:'Landscape', description:'Signed work'};
  localized.translations.fr = {title:'Paysage', description:'Œuvre signée'};
  const draft = {...base(), localized, artistLocale:'fr', winnerMode:'custom_email', winnerAutomatic:true};
  const data = new Map(), store = {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v)};
  saveDraft(store,draft);
  const saved = loadDrafts(store)[0], body = JSON.parse(prepare(saved).body);
  assert.equal(body.details.titleEn,'Landscape');
  assert.deepEqual(body.details.localizedContent, {sourceLanguage:'it', translations:{
    en:{title:'Landscape',description:'Signed work'}, fr:{title:'Paysage',description:'Œuvre signée'}}});
  assert.deepEqual(body.terms.winner,{mode:'custom_email',automatic:true});
  assert.equal(body.terms.artistLocale,'fr');
  const rows = reviewRows(saved,now);
  for (const name of ['titleEn','title_fr','description_fr','artistLocale','winnerAutomatic']) assert.ok(rows.some(row => row.field === name),name);
  assert.throws(() => prepare({...draft, localized:{...localized,translations:{...localized.translations,fr:{title:'bad\nname',description:''}}}}),/invalid_translations/);
});
