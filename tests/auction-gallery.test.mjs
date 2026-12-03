import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auctionGallerySelection, auctionGalleryFingerprint, isLocalGalleryImageId } from '../src/app/auction-gallery.ts';

test('auction gallery offers only photos belonging to the artwork and excludes the cover and duplicate paths', () => {
 const artwork={id:'a',image_path:'media/cover.jpg'};
 const photos=[{id:'p1',artwork_id:'a',image_path:'media/cover.jpg'}, {id:'p2',artwork_id:'a',image_path:'media/detail.jpg'}, {id:'p3',artwork_id:'a',image_path:'media/detail.jpg'}];
 assert.deepEqual(auctionGallerySelection(artwork,photos),['p2']);
 const before=auctionGalleryFingerprint(['p2'],photos);
 assert.notEqual(before,auctionGalleryFingerprint(['p2'],[{...photos[1],image_path:'media/changed.jpg'}]));
 assert.throws(()=>auctionGallerySelection(artwork,[{id:'p2',artwork_id:'other',image_path:'media/detail.jpg'}]),/invalid_response/);
 assert.throws(()=>auctionGalleryFingerprint(['missing'],photos),/review_changed/);
});

test('local legacy photo keys are selectable without treating them as paths or accepting invalid keys', () => {
 const artwork={id:'legacy:17',image_path:'media/cover.jpg'};
 const photos=[{id:'foto:particolare-é',artwork_id:'legacy:17',image_path:'media/detail.jpg'}];
 assert.deepEqual(auctionGallerySelection(artwork,photos),['foto:particolare-é']);
 assert.equal(isLocalGalleryImageId('foto:particolare-é'),true);
 for(const bad of ['', 'foto:\0id', 'x'.repeat(1025), 'é'.repeat(513)]) assert.equal(isLocalGalleryImageId(bad),false);
 assert.throws(()=>auctionGallerySelection(artwork,[{...photos[0],artwork_id:'another'}]),/invalid_response/);
});
