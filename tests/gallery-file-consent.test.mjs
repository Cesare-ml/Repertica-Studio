import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');

const compile = api => {
  const add = source.match(/^  async addGalleryPhoto\(\)[\s\S]*?^  }/m);
  const navigate = source.match(/^  navigate\([\s\S]*?^  }/m);
  const close = source.match(/^  closeGallery\([\s\S]*?^  }/m);
  assert.ok(add && navigate && close);
  const clearMetadata = source.match(/^  clearMetadataImport\([\s\S]*?^  }/m);
  if (navigate[0].includes('this.clearMetadataImport()')) assert.ok(clearMetadata);
  const methods = [add[0].replace(': Promise<void>', ''),
    navigate[0].replace('section: Section','section').replace(': void',''),
    close[0].replace(': void','')];
  if (clearMetadata) methods.push(clearMetadata[0].replace(': void',''));
  return new Function('api', 'return ({' + methods.join(',') + '})')(api);
};

test('local file gallery addition holds the original intent across asynchronous boundaries', async () => {
  for (const scenario of ['normal','no-caption','cancel','picker-error','duplicate','navigation','closed','reopened',
    'caption','kind','list','artwork','busy','loading','uninitialized','missing','full','import-error','import-failed',
    'empty','multiple','trashed','stale-import','read-error','revision','path','name','wrong-id','inactive','stale-read',
    'write-error','write-error-list-error','stale-write','stale-list','list-error']) {
    const artwork={id:'a',title:'Work A'};
    const original=Array.from({length:scenario==='full'?20:1},(_,i)=>({id:'old'+i}));
    const item={id:'m',state:scenario==='trashed'?'TRASHED':'ACTIVE',current_revision_id:'r1',image_path:'media/new.png',original_name:'new.png'};
    const added={id:'g',artwork_id:'a'};
    const calls=[];
    let release;
    const ctx={busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
      section:'artworks',artworks:scenario==='missing'?[]:[artwork],galleryArtwork:artwork,galleryImages:original,
      galleryCaption:scenario==='no-caption'?'':'caption',galleryKind:'OTHER',galleryFileOperation:null,
      galleryPreviews:{},libraryPicker:null,errorMessage:'',notice:'',sessionImports:new Set(['unrelated']),
      tr:String,error:String,change:{detectChanges(){}},cancelGalleryCaptionEdit(){},
      async pickPhoto(){assert.equal(this.busy,true);calls.push('pick');
        if(scenario==='duplicate')await new Promise(r=>release=r);
        if(scenario==='navigation'){this.navigate('overview');this.navigate('artworks');}
        if(scenario==='closed')this.closeGallery();
        if(scenario==='reopened'){this.closeGallery();this.galleryArtwork=artwork;this.galleryImages=original;this.galleryCaption='caption';}
        if(scenario==='caption')this.galleryCaption='other';
        if(scenario==='kind')this.galleryKind='DETAIL';
        if(scenario==='list')original.push({id:'changed'});
        if(scenario==='artwork')artwork.title='Changed';
        if(scenario==='picker-error')throw Error('Picker failed');
        return scenario==='cancel'?null:'synthetic.png';}};
    Object.assign(ctx,compile({
      async mediaImport(paths){assert.equal(ctx.busy,true);assert.deepEqual(paths,['synthetic.png']);calls.push('import');
        if(scenario==='import-error')throw Error('Import failed');
        if(scenario==='stale-import'){ctx.navigate('overview');ctx.navigate('artworks');}
        return {imported:scenario==='empty'?[]:scenario==='multiple'?[item,item]:[item],
          failed:scenario==='import-failed'?[{path:'synthetic.png',message:'bad file'}]:[]};},
      async mediaDetail(id){assert.equal(ctx.busy,true);assert.equal(id,'m');calls.push('read');
        if(scenario==='read-error')throw Error('Read failed');
        if(scenario==='stale-read')ctx.galleryImages=[...original];
        return {item:{...item,id:scenario==='wrong-id'?'other':item.id,
          state:scenario==='inactive'?'TRASHED':item.state,current_revision_id:scenario==='revision'?'r2':'r1',
          image_path:scenario==='path'?'other.png':item.image_path,original_name:scenario==='name'?'other.png':item.original_name}};},
      async artworkAddGalleryFromMedia(id,media,caption,kind){assert.equal(ctx.busy,true);
        assert.deepEqual([id,media,caption,kind],['a','m',scenario==='no-caption'?null:'caption','OTHER']);calls.push('write');
        if(scenario==='stale-write')ctx.closeGallery();
        if(scenario.startsWith('write-error'))throw Error('Write failed');},
      async listArtworkGallery(id){assert.equal(ctx.busy,true);assert.equal(id,'a');calls.push('list');
        if(scenario==='stale-list'){ctx.closeGallery();ctx.galleryArtwork={id:'b'};ctx.galleryImages=[{id:'b-photo'}];}
        if(scenario==='list-error'||scenario==='write-error-list-error')throw Error('List failed');
        return [...original,added];}
    }));
    const pending=ctx.addGalleryPhoto();
    if(scenario==='duplicate'){await ctx.addGalleryPhoto();assert.deepEqual(calls,['pick']);release();}
    await pending;
    const noPick=['busy','loading','uninitialized','missing','full'];
    const noImport=['cancel','picker-error','navigation','closed','reopened','caption','kind','list','artwork'];
    const noRead=['import-error','import-failed','empty','multiple','trashed','stale-import'];
    const noWrite=['read-error','revision','path','name','wrong-id','inactive','stale-read'];
    const expected=noPick.includes(scenario)?[]:noImport.includes(scenario)?['pick']:
      noRead.includes(scenario)?['pick','import']:noWrite.includes(scenario)?['pick','import','read']:
      scenario==='stale-write'?['pick','import','read','write']:['pick','import','read','write','list'];
    assert.deepEqual(calls,expected,scenario);
    assert.equal(ctx.busy,scenario==='busy');
    assert.equal(ctx.galleryFileOperation,null);
    assert.deepEqual([...ctx.sessionImports],['unrelated']);
    const success=['normal','no-caption','duplicate'].includes(scenario);
    assert.equal(ctx.notice,success?'Fotografia aggiunta alla galleria':'',scenario);
    if(success){assert.equal(ctx.galleryCaption,'');assert.equal(ctx.galleryImages.at(-1),added);}
    if(scenario==='stale-list')assert.deepEqual(ctx.galleryImages,[{id:'b-photo'}]);
    if(scenario==='stale-write')assert.deepEqual(ctx.galleryImages,[]);
    if(scenario.startsWith('write-error'))assert.match(ctx.errorMessage,/Write failed/);
    if(scenario==='write-error')assert.equal(ctx.galleryImages.at(-1),added);
    if(scenario==='list-error')assert.match(ctx.errorMessage,/List failed/);
    if(scenario==='import-failed')assert.match(ctx.errorMessage,/bad file/);
  }
});
