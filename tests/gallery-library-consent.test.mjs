import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');

const compile = api => {
  const opening = source.match(/^  openLibraryPicker\([\s\S]*?^  }/m);
  const picked = source.match(/^  async onLibraryPicked\([\s\S]*?^  }/m);
  const navigate = source.match(/^  navigate\([\s\S]*?^  }/m);
  const close = source.match(/^  closeGallery\([\s\S]*?^  }/m);
  assert.ok(opening && picked && navigate && close);
  const clearMetadata = source.match(/^  clearMetadataImport\([\s\S]*?^  }/m);
  if (navigate[0].includes('this.clearMetadataImport()')) assert.ok(clearMetadata);
  const methods = opening[0].replace(/purpose: [^,]+, artworkId\?: string/, 'purpose, artworkId').replace(': void', '') + ',' +
    picked[0].replace('item: MediaItem', 'item').replace(': Promise<void>', '') + ',' +
    navigate[0].replace('section: Section', 'section').replace(': void', '') + ',' + close[0].replace(': void', '') +
    (clearMetadata ? ',' + clearMetadata[0].replace(': void', '') : '');
  return new Function('api', 'return ({' + methods + '})')(api);
};

test('gallery library addition binds picker, artwork, caption, kind and media revision', async () => {
  for (const scenario of ['normal','no-caption','navigation','closed','reopened','stale-event','busy','duplicate',
    'changed-caption','changed-kind','changed-list','changed-artwork','full','wrong-artwork','loading','uninitialized',
    'trashed','wrong-id','changed-revision','changed-path','changed-name','trashed-read','read-error','stale-read',
    'write-error','write-error-readback-error','stale-write','stale-list','list-error']) {
    const artwork={id:'a',title:'Work A'};
    const item={id:'m',state:scenario==='trashed'?'TRASHED':'ACTIVE',current_revision_id:'r1',image_path:'media/new.png',original_name:'new.png'};
    const added={id:'g',artwork_id:'a',caption:'caption'};
    const original=Array.from({length:scenario==='full'?20:1},(_,i)=>({id:'old'+i}));
    const calls=[];
    let release;
    const ctx={busy:false,loading:scenario==='loading',initialized:scenario!=='uninitialized',
      section:'artworks',artworks:[artwork],galleryArtwork:artwork,galleryImages:original,galleryCaption:scenario==='no-caption'?'':'caption',
      galleryKind:'OTHER',libraryPicker:null,galleryPreviews:{},errorMessage:'',notice:'',
      tr:String,error:String,change:{detectChanges(){}},cancelGalleryCaptionEdit(){}};
    Object.assign(ctx,compile({
      async mediaDetail(id){assert.equal(ctx.busy,true);assert.equal(id,'m');calls.push('read');
        if(scenario==='duplicate')await new Promise(r=>release=r);
        if(scenario==='stale-read')ctx.galleryImages=[...original];
        if(scenario==='read-error')throw Error('Read failed');
        return {item:{...item,id:scenario==='wrong-id'?'other':item.id,
          current_revision_id:scenario==='changed-revision'?'r2':'r1',image_path:scenario==='changed-path'?'other.png':item.image_path,
          original_name:scenario==='changed-name'?'other.png':item.original_name,state:scenario==='trashed-read'?'TRASHED':'ACTIVE'}};},
      async artworkAddGalleryFromMedia(id,media,caption,kind){assert.equal(ctx.busy,true);
        assert.deepEqual([id,media,caption,kind],['a','m',scenario==='no-caption'?null:'caption','OTHER']);
        calls.push('write');
        if(scenario==='stale-write')ctx.closeGallery();
        if(scenario.startsWith('write-error'))throw Error('Write failed');},
      async listArtworkGallery(id){assert.equal(ctx.busy,true);assert.equal(id,'a');calls.push('list');
        if(scenario==='stale-list'){ctx.closeGallery();ctx.galleryArtwork={id:'b'};ctx.galleryImages=[{id:'b-photo'}];}
        if(scenario==='list-error'||scenario==='write-error-readback-error')throw Error('List failed');
        return [...original,added];}
    }));
    ctx.openLibraryPicker('existing-gallery',scenario==='wrong-artwork'?'b':'a');
    const picker=ctx.libraryPicker;
    const invalid=['full','wrong-artwork','loading','uninitialized'];
    if(invalid.includes(scenario))assert.equal(picker,null);else assert.ok(picker);
    if(scenario==='navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
    if(scenario==='closed')ctx.closeGallery();
    if(scenario==='reopened'){ctx.closeGallery();ctx.galleryArtwork=artwork;ctx.galleryImages=[...original];}
    if(scenario==='stale-event')ctx.openLibraryPicker('existing-gallery','a');
    if(scenario==='busy')ctx.busy=true;
    if(scenario==='changed-caption')ctx.galleryCaption='other';
    if(scenario==='changed-kind')ctx.galleryKind='DETAIL';
    if(scenario==='changed-list')original.push({id:'new'});
    if(scenario==='changed-artwork')artwork.title='Changed';
    const pending=ctx.onLibraryPicked(item,picker);
    if(scenario==='duplicate'){await ctx.onLibraryPicked(item,picker);assert.deepEqual(calls,['read']);release();}
    await pending;
    const noRead=[...invalid,'navigation','closed','reopened','stale-event','busy','changed-caption','changed-kind','changed-list','changed-artwork','trashed'];
    const noWrite=['wrong-id','changed-revision','changed-path','changed-name','trashed-read','read-error','stale-read'];
    const expected=noRead.includes(scenario)?[]:noWrite.includes(scenario)?['read']:scenario==='stale-write'?['read','write']:['read','write','list'];
    assert.deepEqual(calls,expected,scenario);
    assert.equal(ctx.busy,scenario==='busy');
    const success=['normal','no-caption','duplicate'].includes(scenario);
    assert.equal(ctx.notice,success?'Fotografia aggiunta alla galleria':'',scenario);
    if(success){assert.equal(ctx.galleryCaption,'');assert.equal(ctx.galleryImages.at(-1),added);}
    if(scenario==='stale-list')assert.deepEqual(ctx.galleryImages,[{id:'b-photo'}]);
    if(scenario==='stale-write')assert.deepEqual(ctx.galleryImages,[]);
    if(scenario==='stale-event')assert.ok(ctx.libraryPicker && ctx.libraryPicker!==picker);
    if(scenario.startsWith('write-error'))assert.match(ctx.errorMessage,/Write failed/);
    if(scenario==='write-error')assert.equal(ctx.galleryImages.at(-1),added);
    if(scenario==='list-error')assert.match(ctx.errorMessage,/List failed/);
    if(scenario==='read-error')assert.match(ctx.errorMessage,/Read failed/);
  }
});
