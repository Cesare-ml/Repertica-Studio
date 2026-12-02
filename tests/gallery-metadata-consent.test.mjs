import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = api => {
  const methods = ['setGalleryKind','startGalleryCaptionEdit','cancelGalleryCaptionEdit','saveGalleryCaption','updateGalleryMetadata','navigate','closeGallery','clearMetadataImport']
    .map(name => source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  }','m'))?.[0])
    .map(method => method.replace('private ','').replace(': GalleryImage','').replace('kind: PhotoKind','kind')
      .replace("field: 'caption' | 'kind'",'field').replace('value: string','value')
      .replace(': Promise<void>','').replace('section: Section','section').replace(': void','')
      .replace('let saved: GalleryImage','let saved').replace('value as PhotoKind','value'));
  return new Function('api','PHOTO_KINDS','return ({' + methods.join(',') + '})')(api,[{code:'OTHER'},{code:'DETAIL'}]);
};
test('caption and kind edits pin displayed state and verify exact persisted changes', async () => {
  for (const field of ['caption','kind']) {
    for (const scenario of ['normal','clear','busy','loading','uninitialized','stale-row','wrong-artwork','before-error','before-drift',
      'before-navigation','before-close','duplicate','write-error','write-error-read-error','write-navigation','read-navigation',
      'read-close','read-error','wrong-receipt','wrong-readback']) {
      if(field==='kind' && scenario==='clear')continue;
      const artwork={id:'a'};
      const original=['x','y'].map((id,i)=>({id,artwork_id:'a',image_path:'media/'+id,caption:'old',created_at:'t',sort_order:i+1,kind:'OTHER'}));
      const image=scenario==='wrong-artwork'?{...original[0],artwork_id:'b'}:scenario==='stale-row'?{...original[0]}:original[0];
      const input=field==='caption'?(scenario==='clear'?'  ':'  nuova didascalia  '):'DETAIL';
      const expected=original.map((x,i)=>i===0?{...x,[field]:input.trim()||null}:x);
      const calls=[]; let reads=0, release;
      const ctx={initialized:true,loading:false,busy:false,section:'artworks',galleryArtwork:artwork,galleryImages:original,
        galleryFileOperation:null,galleryPreviews:{},libraryPicker:null,editingGalleryCaptionId:null,editingGalleryCaption:'',
        editingGalleryCaptionSnapshot:null,metadataImport:{},metadataSource:'synthetic',metadataImportError:'old',metadataImported:{},errorMessage:'',notice:'',change:{detectChanges(){}},tr:String,error:String};
      const write=async(id,value)=>{
        assert.equal(ctx.busy,true); assert.deepEqual([id,value],['x',input]); calls.push('write');
        if(scenario==='write-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
        if(scenario.startsWith('write-error'))throw Error('Write failed');
        return scenario==='wrong-receipt'?{...expected[0],id:'other'}:expected[0];
      };
      Object.assign(ctx,compile({
        async listArtworkGallery(id){
          assert.equal(ctx.busy,true); assert.equal(id,'a'); calls.push('read'); reads++;
          if(reads===1){
            if(scenario==='before-error')throw Error('Before failed');
            if(scenario==='before-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
            if(scenario==='before-close')ctx.closeGallery();
            if(scenario==='before-drift')return original.map((x,i)=>i===0?{...x,caption:'external'}:x);
            return original.map(x=>({...x}));
          }
          if(scenario==='duplicate')await new Promise(r=>release=r);
          if(scenario==='read-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
          if(scenario==='read-close'){ctx.closeGallery();ctx.galleryArtwork={id:'b'};ctx.galleryImages=[{id:'b-photo'}];}
          if(scenario==='read-error'||scenario==='write-error-read-error')throw Error('Read failed');
          return scenario==='wrong-readback'?original:expected;
        },updateArtworkGalleryCaption:write,updateArtworkGalleryKind:write
      }));
      if(field==='caption'){ctx.startGalleryCaptionEdit(original[0]);ctx.editingGalleryCaption=input;}
      ctx.busy=scenario==='busy'; ctx.loading=scenario==='loading'; ctx.initialized=scenario!=='uninitialized';
      const invoke=()=>field==='caption'?ctx.saveGalleryCaption(image):ctx.setGalleryKind(image,input);
      const pending=invoke();
      if(scenario==='duplicate'){
        for(let i=0;i<6;i++)await Promise.resolve();
        assert.deepEqual(calls,['read','write','read']); await invoke();
        assert.deepEqual(calls,['read','write','read']); release();
      }
      await pending;
      const none=['busy','loading','uninitialized','stale-row','wrong-artwork'];
      const readOnly=['before-error','before-drift','before-navigation','before-close'];
      assert.deepEqual(calls,none.includes(scenario)?[]:readOnly.includes(scenario)?['read']:
        scenario==='write-navigation'?['read','write']:['read','write','read'],field+':'+scenario);
      assert.equal(ctx.busy,scenario==='busy'); assert.equal(ctx.galleryFileOperation,null);
      const success=['normal','clear','duplicate'].includes(scenario);
      assert.equal(ctx.notice,success?(field==='caption'?'Didascalia aggiornata':'Tipo di fotografia aggiornato'):'',field+':'+scenario);
      if(success){assert.deepEqual(ctx.galleryImages,expected);assert.equal(ctx.editingGalleryCaptionId,null);}
      if(scenario.endsWith('navigation')){assert.equal(ctx.metadataImport,null);assert.equal(ctx.metadataSource,null);assert.equal(ctx.metadataImportError,'');assert.equal(ctx.metadataImported,null);}
      if(scenario==='read-close')assert.deepEqual(ctx.galleryImages,[{id:'b-photo'}]);
      if(scenario.startsWith('write-error'))assert.match(ctx.errorMessage,/Write failed/);
      if(scenario==='read-error')assert.match(ctx.errorMessage,/Read failed/);
      if(scenario==='before-error')assert.match(ctx.errorMessage,/Before failed/);
      if(['wrong-receipt','wrong-readback','before-drift'].includes(scenario))assert.match(ctx.errorMessage,/scheda è cambiata/);
    }
  }
});
