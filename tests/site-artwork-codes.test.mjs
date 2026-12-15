import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {copyWebsiteCodes} from '../src/app/site-artwork-codes.ts';
import {siteText} from '../src/app/site-publisher-text.ts';

test('only codes, in visible order, are written once to the clipboard',async()=>{
  const clipboard=[];
  const selection=['art-2026-0012','B_02','G.2025.34'].map(code=>({
    code, get title(){throw Error('title accessed');}, buyer:'private', id:'local', notes:'hidden'
  }));
  assert.equal(await copyWebsiteCodes(selection,async text=>{clipboard.push(text);}), 'codesCopied');
  assert.deepEqual(clipboard,['ART-2026-0012, B_02, G.2025.34']);
  const many=Array.from({length:24},(_,i)=>({code:'ABCDEFGHIJKL-2026-'+String(i).padStart(19,'0')}));
  assert.equal(await copyWebsiteCodes(many,async text=>{clipboard.push(text);}), 'codesCopied');
  assert.equal(clipboard[1].length,934);
});

test('reject the whole list for unsupported formats, duplicates, empty and oversized selections',async()=>{
  let writes=0;
  const write=async()=>{writes++;};
  for (const bad of [null,undefined,'','A-2026_03','A-1','a-01','A-02, B-03','A-02\nB-03','NUL.023',
    'prn.02','LPT9.2025.05','COM0.05','CON.99','AUX.0003','A-0000-23','ABCDEFGHIJKLM_09','A-12345678901234567890']){
    assert.equal(await copyWebsiteCodes([{code:'A-01'},{code:bad}],write),'codesInvalid');
  }
  for(const size of [0,25]){
    const list=Array.from({length:size},(_,i)=>({code:'ART-'+(10+i)}));
    assert.equal(await copyWebsiteCodes(list,write),'codesCount');
  }
  assert.equal(writes,0);
});

test('no false success when clipboard access fails and both guide entry points are named',async()=>{
  assert.equal(await copyWebsiteCodes([{code:'ART-0003'}],async()=>{throw Error('Denied');}),'codesBlocked');
  assert.match(siteText('codesCopied','it'),/INIZIA-QUI.*Codice dell’opera/);
  assert.match(siteText('codesCopied','en'),/START-HERE.*Artwork code/);
});

test('the archive selection action works independently of the direct publisher',()=>{
  const app=readFileSync(new URL('../src/app/app.component.ts',import.meta.url),'utf8');
  const html=readFileSync(new URL('../src/app/app.component.html',import.meta.url),'utf8');
  const bar=html.split('*ngIf="pickedArtworks.length"')[1].split('</div>')[0];
  assert.match(bar,/copySelectedWebsiteCodes\(\)/);
  assert.doesNotMatch(bar,/website\.ready|website\.origin|publisherEnabled/);
  assert.match(app,/get pickedArtworks\(\).*this\.visibleArtworks\.filter\(a => this\.selectedArtworkIds\.has\(a\.id\)\)/);
  const action=app.split('async copySelectedWebsiteCodes()')[1].split('get currentTitle')[0];
  assert.match(action,/copyWebsiteCodes\(this\.pickedArtworks, text => navigator\.clipboard\.writeText\(text\)\)/);
  assert.doesNotMatch(action,/invoke\(|website\.(open|connect|save|tick)\(|fetch\(/);
});
