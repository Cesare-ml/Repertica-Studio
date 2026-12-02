import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmed } from '../src/app/confirm-dialog.ts';

const source = readFileSync(new URL('../src/app/app.component.ts', import.meta.url), 'utf8');
const compile = api => {
  const match = source.match(/  async chooseCoverPhoto\(artwork: Artwork\): Promise<void> \{[\s\S]*?\n  \}/);
  assert.ok(match);
  const method = match[0].replace('artwork: Artwork', 'artwork').replace(': Promise<void>', '');
  return new Function('confirmed', 'api', 'return ({' + method + '})')(confirmed, api).chooseCoverPhoto;
};
test('existing cover replacement requires current artwork and explicit consent', async () => {
  for (const scenario of ['normal','first-cover','cancel-picker','picker-error','stale-picker','cancel-confirm','deny-confirm',
    'stale-confirm','changed-cover','reopened','duplicate','stale-import','failed-import','empty-import','ipc-error',
    'refresh-error','stale-preview','busy','loading','uninitialized','missing-artwork','wrong-draft']) {
    const artwork={id:'a',title:'Work A',image_path:scenario==='first-cover'?null:'media/old.png'};
    const calls=[];
    let releasePick;
    const ctx={
      busy:scenario==='busy',loading:scenario==='loading',initialized:scenario!=='uninitialized',
      artworkDialog:true,artworkDraft:{id:scenario==='wrong-draft'?'b':'a'},section:'artworks',
      artworks:scenario==='missing-artwork'?[]:[artwork],thumbnails:{a:'old'},photoEditor:null,
      tr:String,error:String,fileName:p=>p.split('/').pop(),change:{detectChanges(){}},
      errorMessage:'',notice:'',
      async pickPhoto(){assert.equal(this.busy,true);calls.push('pick');
        if(scenario==='picker-error')throw Error('Picker failed');
        if(scenario==='duplicate')await new Promise(r=>releasePick=r);
        if(scenario==='stale-picker')this.section='overview';
        return scenario==='cancel-picker'?null:'/synthetic/new.png';},
      async refresh(){assert.equal(this.busy,true);calls.push('refresh');this.artworks=[{...artwork}];
        if(scenario==='refresh-error')this.errorMessage='Refresh failed';}
    };
    globalThis.window={confirm:async message=>{
      assert.equal(ctx.busy,true);assert.match(message,/Work A/);assert.match(message,/old\.png.*new\.png/);calls.push('confirm');
      if(scenario==='stale-confirm')ctx.section='overview';
      if(scenario==='changed-cover')artwork.image_path='media/changed.png';
      if(scenario==='reopened')ctx.artworkDraft={id:'a'};
      if(scenario==='deny-confirm')throw Error('Permission denied');
      return scenario!=='cancel-confirm';
    }};
    ctx.chooseCoverPhoto=compile({
      mediaImport:async paths=>{assert.equal(ctx.busy,true);assert.deepEqual(paths,['/synthetic/new.png']);calls.push('import');
        if(scenario==='stale-import')ctx.artworks=[{...artwork}];
        return {failed:scenario==='failed-import'?[{path:'synthetic',message:'Invalid'}]:[],
          imported:scenario==='empty-import'?[]:[{id:'m',title:'New cover'}]};},
      artworkSetCoverFromMedia:async(id,media)=>{assert.equal(ctx.busy,true);assert.deepEqual([id,media],['a','m']);
        calls.push('set');if(scenario==='ipc-error')throw Error('IPC failed');},
      mediaPreview:async(id,size)=>{assert.equal(ctx.busy,true);assert.deepEqual([id,size],['m',1400]);calls.push('preview');
        if(scenario==='stale-preview')ctx.section='overview';return {data_url:'synthetic'};}
    });
    try {
      const pending=ctx.chooseCoverPhoto(artwork);
      if(scenario==='duplicate'){await ctx.chooseCoverPhoto(artwork);assert.deepEqual(calls,['pick']);releasePick();}
      await pending;
      const expected=[];
      if(!['busy','loading','uninitialized','missing-artwork','wrong-draft'].includes(scenario)){
        expected.push('pick');
        if(!['cancel-picker','picker-error','stale-picker'].includes(scenario)){
          if(scenario!=='first-cover')expected.push('confirm');
          if(!['cancel-confirm','deny-confirm','stale-confirm','changed-cover','reopened'].includes(scenario)){
            expected.push('import');
            if(!['stale-import','failed-import','empty-import'].includes(scenario)){
              expected.push('set','refresh');
              if(!['ipc-error','refresh-error'].includes(scenario))expected.push('preview');
            }
          }
        }
      }
      assert.deepEqual(calls,expected,scenario);
      assert.equal(ctx.busy,scenario==='busy');
      const success=expected.includes('preview');
      assert.equal(ctx.notice,success?'Immagine principale salvata':'');
      assert.equal(ctx.photoEditor?.mediaId,success&&scenario!=='stale-preview'?'m':undefined);
      if(scenario==='ipc-error')assert.match(ctx.errorMessage,/IPC failed/);
      if(scenario==='refresh-error')assert.match(ctx.errorMessage,/Refresh failed/);
    } finally {delete globalThis.window;}
  }
});
