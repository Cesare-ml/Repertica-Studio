import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');

const compile = api => {
  const methods = ['moveGalleryPhoto','navigate','closeGallery','cancelGalleryCaptionEdit','clearMetadataImport']
    .map(name => source.match(new RegExp('^  (?:async )?' + name + '\\([\\s\\S]*?^  }','m'))?.[0])
    .filter(Boolean)
    .map(method => method.replace(': GalleryImage','').replace(": 'up' | 'down'",'')
      .replace(': Promise<void>','').replace('section: Section','section').replace(': void',''));
  assert.ok(methods.some(m => m.startsWith('  async moveGalleryPhoto')));
  return new Function('api','return ({' + methods.join(',') + '})')(api);
};

test('relative gallery reorder pins the neighbor and holds the lock through readback', async () => {
  for (const scenario of ['normal','up','busy','loading','uninitialized','wrong-artwork','stale-row','first','last',
    'invalid-direction','before-error','before-drift','before-navigation','before-close','duplicate',
    'write-error','write-error-read-error','write-navigation','read-navigation','read-close','read-error','wrong-order','wrong-position']) {
    const artwork={id:'a'};
    const original=['x','y','z'].map((id,i)=>({id,artwork_id:'a',sort_order:i+1,caption:null,kind:'OTHER'}));
    const direction=scenario==='up'||scenario==='first'?'up':scenario==='invalid-direction'?'sideways':'down';
    const image=scenario==='wrong-artwork'?{...original[1],artwork_id:'b'}:scenario==='stale-row'?{...original[1]}:
      scenario==='first'?original[0]:scenario==='last'?original[2]:original[1];
    const expected=(direction==='up'?['y','x','z']:['x','z','y']).map((id,i)=>({...original.find(x=>x.id===id),sort_order:i+1}));
    const calls=[]; let reads=0, release;
    const ctx={initialized:scenario!=='uninitialized',loading:scenario==='loading',busy:scenario==='busy',
      section:'artworks',galleryArtwork:artwork,galleryImages:original,galleryFileOperation:null,galleryPreviews:{},
      libraryPicker:null,editingGalleryCaptionId:'y',editingGalleryCaption:'draft',errorMessage:'',notice:'',
      change:{detectChanges(){}},tr:String,error:String};
    Object.assign(ctx,compile({
      async listArtworkGallery(id){
        assert.equal(ctx.busy,true); assert.equal(id,'a'); calls.push('read'); reads++;
        if(reads===1){
          if(scenario==='before-error')throw Error('Before failed');
          if(scenario==='before-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
          if(scenario==='before-close')ctx.closeGallery();
          if(scenario==='before-drift')return [...original].reverse();
          return original.map(x=>({...x}));
        }
        if(scenario==='duplicate')await new Promise(r=>release=r);
        if(scenario==='read-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
        if(scenario==='read-close'){ctx.closeGallery();ctx.galleryArtwork={id:'b'};ctx.galleryImages=[{id:'b-photo'}];}
        if(scenario==='read-error'||scenario==='write-error-read-error')throw Error('Read failed');
        if(scenario==='wrong-order')return original;
        if(scenario==='wrong-position')return expected.map(x=>({...x,sort_order:1}));
        return expected;
      },
      async moveArtworkGalleryImage(id,photo,d){
        assert.equal(ctx.busy,true); assert.deepEqual([id,photo,d],['a','y',direction]);calls.push('write');
        if(scenario==='write-navigation'){ctx.navigate('overview');ctx.navigate('artworks');}
        if(scenario.startsWith('write-error'))throw Error('Write failed');
      }
    }));
    const pending=ctx.moveGalleryPhoto(image,direction);
    if(scenario==='duplicate'){
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      assert.deepEqual(calls,['read','write','read']);
      await ctx.moveGalleryPhoto(image,direction);
      assert.deepEqual(calls,['read','write','read']); release();
    }
    await pending;
    const noCalls=['busy','loading','uninitialized','wrong-artwork','stale-row','first','last','invalid-direction'];
    const readOnly=['before-error','before-drift','before-navigation','before-close'];
    assert.deepEqual(calls,noCalls.includes(scenario)?[]:readOnly.includes(scenario)?['read']:
      scenario==='write-navigation'?['read','write']:['read','write','read'],scenario);
    assert.equal(ctx.busy,scenario==='busy');
    assert.equal(ctx.galleryFileOperation,null);
    const success=['normal','up','duplicate'].includes(scenario);
    assert.equal(ctx.notice,success?'Ordine fotografie aggiornato':'',scenario);
    if(success)assert.deepEqual(ctx.galleryImages,expected);
    if(scenario==='before-drift')assert.deepEqual(ctx.galleryImages,[...original].reverse());
    if(scenario==='read-close')assert.deepEqual(ctx.galleryImages,[{id:'b-photo'}]);
    if(scenario.startsWith('write-error'))assert.match(ctx.errorMessage,/Write failed/);
    if(scenario==='write-error')assert.deepEqual(ctx.galleryImages,expected);
    if(scenario==='read-error')assert.match(ctx.errorMessage,/Read failed/);
    if(scenario==='before-error')assert.match(ctx.errorMessage,/Before failed/);
    if(['wrong-order','wrong-position','before-drift'].includes(scenario))assert.match(ctx.errorMessage,/scheda è cambiata/);
  }
});
