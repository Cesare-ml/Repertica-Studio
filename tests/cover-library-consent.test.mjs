import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = api => {
  const opening = source.match(/^  openLibraryPicker\([\s\S]*?^  }/m);
  const picked = source.match(/^  async onLibraryPicked\([\s\S]*?^  }/m);
  const navigate = source.match(/^  navigate\([\s\S]*?^  }/m);
  const clearMetadata = source.match(/^  clearMetadataImport\([\s\S]*?^  }/m);
  assert.ok(opening && picked && navigate && clearMetadata);
  const methods = opening[0].replace(/purpose: [^,]+, artworkId\?: string/, 'purpose, artworkId').replace(': void', '') + ',' +
    picked[0].replace('item: MediaItem', 'item').replace(': Promise<void>', '') + ',' +
    navigate[0].replace('section: Section', 'section').replace(': void', '') + ',' +
    clearMetadata[0].replace(': void', '');
  return new Function('confirmed', 'api', 'return ({' + methods + '})')(confirmed, api);
};

test('library cover replacement binds picker, artwork and selected revision to consent', async () => {
  for (const scenario of ['normal','first-cover','cancel','deny','stale-open','changed-cover','reopened','navigation',
    'stale-event','closed','busy','duplicate','stale-confirm','closed-confirm','stale-read','changed-revision',
    'changed-path','wrong-id','changed-name','trashed','trashed-read','read-error','write-error','refresh-error',
    'invalid-open','loading-open','uninitialized-open']) {
    const artwork={id:'a',title:'Work A',image_path:scenario==='first-cover'?null:'media/old.png'};
    const item={id:'m',state:scenario==='trashed'?'TRASHED':'ACTIVE',current_revision_id:'r1',image_path:'media/new.png',original_name:'new.png'};
    const calls=[];
    let release;
    const ctx={busy:false,loading:scenario==='loading-open',initialized:scenario!=='uninitialized-open',
      artworkDialog:true,artworkDraft:{id:scenario==='invalid-open'?'b':'a'},section:'artworks',artworks:[artwork],
      metadataImport:{preview:true},metadataSource:'synthetic.json',metadataImportError:'old',metadataImported:1,
      libraryPicker:null,thumbnails:{a:'old'},errorMessage:'',notice:'',
      tr:String,error:String,fileName:p=>p.split('/').pop(),change:{detectChanges(){}},
      async refresh(){assert.equal(this.busy,true);calls.push('refresh');this.artworks=[{...artwork}];
        if(scenario==='refresh-error')this.errorMessage='Refresh failed';},
    };
    Object.assign(ctx,compile({
      async mediaDetail(id){assert.equal(ctx.busy,true);assert.equal(id,'m');calls.push('read');
        if(scenario==='stale-read')ctx.artworks=[{...artwork}];
        if(scenario==='read-error')throw Error('Read failed');
        return {item:{...item,current_revision_id:scenario==='changed-revision'?'r2':'r1',
          image_path:scenario==='changed-path'?'other.png':item.image_path,id:scenario==='wrong-id'?'other':'m',
          original_name:scenario==='changed-name'?'other.png':item.original_name,
          state:scenario==='trashed-read'?'TRASHED':'ACTIVE'}};},
      async artworkSetCoverFromMedia(id,media){assert.equal(ctx.busy,true);assert.deepEqual([id,media],['a','m']);
        calls.push('write');if(scenario==='write-error')throw Error('Write failed');}
    }));
    globalThis.window={confirm:async message=>{
      assert.equal(ctx.busy,true);assert.match(message,/Work A/);assert.match(message,/old\.png.*new\.png/);calls.push('confirm');
      if(scenario==='duplicate')await new Promise(r=>release=r);
      if(scenario==='stale-confirm')ctx.artworkDraft={id:'a'};
      if(scenario==='closed-confirm')ctx.libraryPicker=null;
      if(scenario==='deny')throw Error('Denied');
      return scenario!=='cancel';
    }};
    try {
      ctx.openLibraryPicker('existing-cover','a');
      const picker=ctx.libraryPicker;
      if(['invalid-open','loading-open','uninitialized-open'].includes(scenario))assert.equal(picker,null);
      else assert.ok(picker);
      if(scenario==='stale-open')ctx.artworks=[{...artwork}];
      if(scenario==='changed-cover')artwork.image_path='media/different.png';
      if(scenario==='reopened')ctx.artworkDraft={id:'a'};
      if(scenario==='navigation'){
        ctx.navigate('overview');ctx.navigate('artworks');
        assert.deepEqual([ctx.metadataImport,ctx.metadataSource,ctx.metadataImportError,ctx.metadataImported], [null,null,'',null]);
      }
      if(scenario==='stale-event')ctx.openLibraryPicker('existing-cover','a');
      if(scenario==='closed')ctx.libraryPicker=null;
      if(scenario==='busy')ctx.busy=true;
      const pending=ctx.onLibraryPicked(item,picker);
      if(scenario==='duplicate'){await ctx.onLibraryPicked(item,picker);assert.deepEqual(calls,['confirm']);release();}
      await pending;
      const expected=[];
      if(!['stale-open','changed-cover','reopened','navigation','stale-event','closed','busy','trashed',
        'invalid-open','loading-open','uninitialized-open'].includes(scenario)){
        if(scenario!=='first-cover')expected.push('confirm');
        if(!['cancel','deny','stale-confirm','closed-confirm'].includes(scenario)){
          expected.push('read');
          if(!['stale-read','changed-revision','changed-path','wrong-id','changed-name','trashed-read','read-error'].includes(scenario))
            expected.push('write','refresh');
        }
      }
      assert.deepEqual(calls,expected,scenario);
      assert.equal(ctx.busy,scenario==='busy');
      assert.equal(ctx.notice,expected.includes('write')&&!['write-error','refresh-error'].includes(scenario)?'Copertina aggiornata':'');
      if(scenario==='stale-event')assert.ok(ctx.libraryPicker && ctx.libraryPicker!==picker);
      if(scenario==='write-error')assert.match(ctx.errorMessage,/Write failed/);
      if(scenario==='read-error')assert.match(ctx.errorMessage,/Read failed/);
      if(scenario==='refresh-error')assert.match(ctx.errorMessage,/Refresh failed/);
    } finally {delete globalThis.window;}
  }
});
