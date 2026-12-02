import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, unlink, symlink, mkdir, readdir, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyArchiveMediaBatches, prepareRemainingBatches, recoveryChecklist } from '../scripts/verify-archive-media-batches.mjs';

const pkg=(code,collectors=[])=>({format:'repertica-studio-archive-relations-v2',artworks:[{code,title:code,status:'available'}],collectors,sales:[],covers:[],gallery:[]});
async function fixture(t,packages=[pkg('A'),pkg('B')]) {
  const root=await mkdtemp(join(tmpdir(),'repertica-verify-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const entries=[];
  for(const [i,p] of packages.entries()) {
    const file=`package-${String(i+1).padStart(4,'0')}.json`,data=Buffer.from(JSON.stringify(p));
    await writeFile(join(root,file),data);
    entries.push({file,sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length,artworks:p.artworks.length,
      collectors:p.collectors.length,sales:p.sales.length,photographs:p.covers.length+p.gallery.length});
  }
  const manifest={format:'repertica-studio-media-batches-v1',packages:entries};
  const save=()=>writeFile(join(root,'manifest.json'),JSON.stringify(manifest));
  await save(); return {root,manifest,save};
}
test('verifies complete directory and leaves bytes untouched',async t=>{
  const {root}=await fixture(t);
  const before=await readFile(join(root,'package-0001.json'));
  assert.deepEqual(await verifyArchiveMediaBatches(root),{packages:2,artworks:2,collectors:0,sales:0,photographs:0});
  assert.deepEqual(await readFile(join(root,'package-0001.json')),before);
});
test('rejects changed bytes, missing files and unlisted files',async t=>{
  const {root}=await fixture(t); const p=join(root,'package-0001.json');
  const before=await readFile(p); const changed=Buffer.from(before); changed[0]=32;
  await writeFile(p,changed); await assert.rejects(verifyArchiveMediaBatches(root),/integrity/);
  await writeFile(p,before); await writeFile(join(root,'extra.json'),'{}');
  await assert.rejects(verifyArchiveMediaBatches(root),/contents/);
  await unlink(join(root,'extra.json')); await unlink(p);
  await assert.rejects(verifyArchiveMediaBatches(root),/contents/);
});
test('rejects traversal, reordered names and false counts',async t=>{
  const {root,manifest,save}=await fixture(t); const entry=manifest.packages[0];
  entry.file='../outside.json'; await save(); await assert.rejects(verifyArchiveMediaBatches(root),/entry/);
  entry.file='package-0002.json'; await save(); await assert.rejects(verifyArchiveMediaBatches(root),/entry/);
  entry.file='package-0001.json'; entry.artworks=2; await save(); await assert.rejects(verifyArchiveMediaBatches(root),/count/);
});
test('rejects cross-batch codes and collector contacts',async t=>{
  const a=await fixture(t,[pkg('ART-1'),pkg('art-1')]);
  await assert.rejects(verifyArchiveMediaBatches(a.root),/artwork code/);
  const aSale=soldPackage('A','1','Ada','x@example.invalid'), bSale=soldPackage('B','2','Other','X@example.invalid');
  const b=await fixture(t,[aSale,bSale]);
  await assert.rejects(verifyArchiveMediaBatches(b.root),/collector contact/);
});
test('rejects duplicate manifest keys and symlink packages',async t=>{
  const {root,save}=await fixture(t);
  const path=join(root,'manifest.json'); const valid=await readFile(path,'utf8');
  await writeFile(path,valid.replace('{','{"format":"bad",'));
  await assert.rejects(verifyArchiveMediaBatches(root),/Duplicate JSON field/); await save();
  const p=join(root,'package-0001.json'); await unlink(p);
  try { await symlink(join(root,'package-0002.json'),p,'file'); }
  catch(e) { if(['EPERM','EACCES','ENOSYS'].includes(e.code)) {t.skip('Symlink creation unavailable');return;} throw e; }
  await assert.rejects(verifyArchiveMediaBatches(root),/Invalid local file/);
});

const manifestDigest=async root=>createHash('sha256').update(await readFile(join(root,'manifest.json'))).digest('hex');
test('manual recovery renumbers explicitly absent packages without changing any payload or source file',async t=>{
  const {root}=await fixture(t,[pkg('A'),pkg('B'),pkg('C')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  const before=await Promise.all((await readdir(root)).sort().map(async name=>[name,await readFile(join(root,name))]));
  const digest=await manifestDigest(root);
  assert.deepEqual(await prepareRemainingBatches(root,dest,digest,[2,3]),{packages:2,artworks:2,collectors:0,sales:0,photographs:0});
  assert.deepEqual(await readFile(join(dest,'package-0001.json')),await readFile(join(root,'package-0002.json')));
  assert.deepEqual(await readFile(join(dest,'package-0002.json')),await readFile(join(root,'package-0003.json')));
  assert.deepEqual(await verifyArchiveMediaBatches(dest),{packages:2,artworks:2,collectors:0,sales:0,photographs:0});
  for(const [name,bytes] of before) assert.deepEqual(await readFile(join(root,name)),bytes);
});
test('recovery refuses ambiguous or unpinned selections without creating output',async t=>{
  const {root}=await fixture(t,[pkg('A'),pkg('B'),pkg('C')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  for(const indexes of [[],[1,2,3],[2,2],[3,2],[0],[4],[1.5],['2']]) {
    await assert.rejects(prepareRemainingBatches(root,dest,digest,indexes),/subset/);
    await assert.rejects(lstat(dest),{code:'ENOENT'});
  }
  await assert.rejects(prepareRemainingBatches(root,dest,'0'.repeat(64),[2]),/manifest changed/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
  await assert.rejects(prepareRemainingBatches(root,join(root,'nested'),digest,[2]),/outside/);
  await assert.rejects(lstat(join(root,'nested')),{code:'ENOENT'});
  await mkdir(dest);await writeFile(join(dest,'keep'),'existing');
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),{code:'EEXIST'});
  assert.equal(await readFile(join(dest,'keep'),'utf8'),'existing');
});
test('recovery refuses a damaged original even when the damaged package is not selected',async t=>{
  const {root}=await fixture(t);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await writeFile(join(root,'package-0001.json'),'tampered');
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/integrity/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

function soldPackage(code,key='buyer-1',first_name='Synthetic',email=null) {
  return {...pkg(code,[{key,first_name,email}]),artworks:[{code,title:code,status:'sold'}],sales:[{
    artwork_code:code,collector_key:key,currency:'EUR',sold_at:'2025-03-04',amount_cents:10000,
    tax_cents:1000,shipping_cents:500,legacy_shares_bp:[2000,3000,5000],allocations:[],
    receipts:[{amount_cents:4000,method:'cash',received_at:'2025-03-05'}],installments:[]
  }]};
}
test('commercial preflight accepts explicit receipts and a separate unpaid plan',async t=>{
  const a=soldPackage('A','1','Ada'),b=soldPackage('B','2','Bob');
  b.sales[0].receipts=[];
  b.sales[0].installments=[{position:1,amount_cents:5000,due_date:'2025-04-01'},{position:2,amount_cents:5000,due_date:'2025-05-01'}];
  const {root}=await fixture(t,[a,b]);
  assert.equal((await verifyArchiveMediaBatches(root)).sales,2);
});
test('commercial preflight rejects inconsistent relationships and cents even with matching outer hashes',async t=>{
  for(const mutate of [
    p=>p.sales[0].collector_key='absent',
    p=>p.sales[0].artwork_code='absent',
    p=>p.sales.push({...p.sales[0]}),
    p=>p.sales=[],
    p=>p.artworks[0].status='available',
    p=>p.collectors.push({key:'unused',first_name:'Unused'}),
    p=>p.sales[0].tax_cents=10001,
    p=>p.sales[0].legacy_shares_bp=[2000,3000,4999],
    p=>p.sales[0].receipts[0].amount_cents=10001,
    p=>p.sales[0].installments=[{position:1,amount_cents:10000}],
    p=>{p.sales[0].receipts=[];p.sales[0].installments=[{position:1,amount_cents:5000},{position:2,amount_cents:4999}]},
  ]) {
    const a=soldPackage('A');mutate(a);
    const {root}=await fixture(t,[a]);
    await assert.rejects(verifyArchiveMediaBatches(root),/Invalid commercial/);
  }
});
test('commercial preflight rejects a collector key split across packages despite different contacts',async t=>{
  const {root}=await fixture(t,[soldPackage('A','1','Ada'),soldPackage('B','1','Bob')]);
  await assert.rejects(verifyArchiveMediaBatches(root),/Invalid commercial/);
});
test('recovery refuses a commercially inconsistent excluded package without writing output',async t=>{
  const bad=soldPackage('A');bad.sales[0].receipts[0].amount_cents=10001;
  const {root}=await fixture(t,[bad,pkg('B')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/Invalid commercial/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

test('commercial preflight validates actual calendar dates and unpaid schedule order',async t=>{
  const plan=()=>{const p=soldPackage('A');p.sales[0].receipts=[];
    p.sales[0].installments=[{position:1,amount_cents:5000,due_date:'2024-02-29'},
      {position:2,amount_cents:5000,due_date:'2024-03-01'}];return p;};
  const valid=plan();valid.sales[0].sold_at='2024-02-29';
  assert.equal((await verifyArchiveMediaBatches((await fixture(t,[valid])).root)).sales,1);
  const sameDay=plan();sameDay.sales[0].installments[1].due_date='2024-02-29';
  assert.equal((await verifyArchiveMediaBatches((await fixture(t,[sameDay])).root)).sales,1);
  for (const [make,mutate] of [
    [()=>soldPackage('A'),p=>p.sales[0].sold_at='2025-02-29'],
    [()=>soldPackage('A'),p=>delete p.sales[0].sold_at],
    [()=>soldPackage('A'),p=>p.sales[0].receipts[0].received_at='2025-04-31'],
    [()=>soldPackage('A'),p=>p.sales[0].receipts[0].received_at='2025-3-05'],
    [plan,p=>p.sales[0].installments[0].due_date='2024-02-30'],
    [plan,p=>p.sales[0].installments[1].due_date='2024-02-28'],
    [plan,p=>delete p.sales[0].installments[1].due_date],
  ]) {
    const p=make();mutate(p);
    await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[p])).root),/Invalid commercial/);
  }
});
test('manual recovery rejects an invalid sale date even in an excluded package',async t=>{
  const bad=soldPackage('A');bad.sales[0].sold_at='2025-02-29';
  const {root}=await fixture(t,[bad,pkg('B')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/Invalid commercial/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

test('commercial preflight checks raw installment notes and rejects unsupported fields',async t=>{
  const plan=()=>{const p=soldPackage('A');p.sales[0].receipts=[];
    p.sales[0].installments=[{position:1,amount_cents:5000,due_date:'2025-04-01'},
      {position:2,amount_cents:5000,due_date:'2025-05-01'}];return p;};
  for(const note of [undefined,null,'','  note  ','🎨'.repeat(500)]) {
    const p=plan();
    if(note!==undefined) p.sales[0].installments[0].notes=note;
    assert.equal((await verifyArchiveMediaBatches((await fixture(t,[p])).root)).sales,1);
  }
  for(const note of [false,42,{},[], 'x\0y','🎨'.repeat(501),' '.repeat(501)]) {
    const p=plan();p.sales[0].installments[0].notes=note;
    await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[p])).root),/Invalid commercial/);
  }
  const unsupported=plan();unsupported.sales[0].installments[0].paid=true;
  await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[unsupported])).root),/Invalid commercial/);
});
test('manual recovery rejects invalid installment notes in an excluded package without output',async t=>{
  const bad=soldPackage('A');bad.sales[0].receipts=[];
  bad.sales[0].installments=[{position:1,amount_cents:5000,due_date:'2025-04-01',notes:'x'.repeat(501)},
    {position:2,amount_cents:5000,due_date:'2025-05-01'}];
  const {root}=await fixture(t,[bad,pkg('B')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/Invalid commercial/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

test('preflight validates optional commercial text and refuses unknown sale or receipt fields',async t=>{
  for(const [field,limit] of [['sale',15000],['notes',2000],['reference',200]]) {
    const make=value=>{const p=soldPackage('A');if(field==='sale')p.sales[0].notes=value;
      else p.sales[0].receipts[0][field]=value;return p;};
    for(const value of [null,'','  valid  ','🎨'.repeat(limit),' '.repeat(limit+1)]) {
      assert.equal((await verifyArchiveMediaBatches((await fixture(t,[make(value)])).root)).sales,1);
    }
    for(const value of [false,42,[],{},'a\0b','🎨'.repeat(limit+1),'x'+' '.repeat(limit)]) {
      await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[make(value)])).root),/Invalid commercial/);
    }
  }
  for(const mutate of [p=>p.sales[0].paid=true,p=>p.sales[0].receipts[0].installment_id=1]) {
    const p=soldPackage('A');mutate(p);
    await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[p])).root),/Invalid commercial/);
  }
});
test('recovery refuses invalid receipt reference in an excluded package without output',async t=>{
  const bad=soldPackage('A');bad.sales[0].receipts[0].reference='x'.repeat(201);
  const {root}=await fixture(t,[bad,pkg('B')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/Invalid commercial/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

test('preflight validates collector fields against native bounds and identity rules',async t=>{
  const good=soldPackage('A');
  Object.assign(good.collectors[0],{last_name:'  Collector  ',email:'  a@example.invalid  ',
    phone:'🎨'.repeat(120),notes:' '.repeat(15001),birth_date:'  ',birth_time:'07:45',website:'🎨'.repeat(500)});
  assert.equal((await verifyArchiveMediaBatches((await fixture(t,[good])).root)).collectors,1);
  for(const bad of [
    {first_name:'\u0085'},{first_name:'a\nb'},{first_name:'🎨'.repeat(241)},
    {last_name:'a\u007fb'},{email:'no-at'},{email:'a @b'},{email:'a@\u0085b'},
    {phone:42},{phone:'🎨'.repeat(121)},{address:'a\0b'},{notes:'x'.repeat(15001)},
    {birth_date:'1981-02-29'},{birth_time:'07:45:00'},{birth_time:'24:00'},
    {instagram:'x'+' '.repeat(300)},{website:[]},{linkedin:'x'.repeat(501)},{private_id:1}
  ]) {
    const p=soldPackage('A');Object.assign(p.collectors[0],bad);
    await assert.rejects(verifyArchiveMediaBatches((await fixture(t,[p])).root));
  }
});
test('recovery refuses invalid collector data in an excluded package without output',async t=>{
  const bad=soldPackage('A');bad.collectors[0].birth_time='24:00';
  const {root}=await fixture(t,[bad,pkg('B')]);
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining'),digest=await manifestDigest(root);
  await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/Invalid collector/);
  await assert.rejects(lstat(dest),{code:'ENOENT'});
});

test('metadata validation accepts native scalar limits and optional fields',async t=>{
  const a=pkg('ART-1');
  Object.assign(a.artworks[0],{title:'🎨'.repeat(240),description:'x'.repeat(40000),
    year:null,width_cm:0.1,height_cm:100000,depth_cm:null,artist_coefficient_override:1,
    fixed_price_cents:100000000000,signed:false,framed:true,final_varnish:false});
  assert.equal((await verifyArchiveMediaBatches((await fixture(t,[a])).root)).artworks,1);
});
test('recovery rejects invalid artwork metadata in an excluded package with valid hashes',async t=>{
  const cases=[
    a=>delete a.title, a=>a.title=' ', a=>a.title='🎨'.repeat(241),
    a=>a.title='bad\u0000title', a=>a.code='x'.repeat(81),
    a=>a.code='ART-9223372036854775807', a=>a.status='unknown',
    a=>a.description='x'.repeat(40001), a=>a.location='a\u0000b',
    a=>a.width_cm=0, a=>a.height_cm='12', a=>a.depth_cm=100001,
    a=>a.artist_coefficient_override=-1,
    a=>a.fixed_price_cents=100000000001, a=>a.signed=null,
    a=>a.framed=1, a=>a.image_path='private.jpg', a=>a.title='\ud800',
  ];
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  for(const mutate of cases) {
    const bad=pkg('A'); mutate(bad.artworks[0]);
    const {root}=await fixture(t,[bad,pkg('B')]);
    await assert.rejects(verifyArchiveMediaBatches(root),/Invalid artwork metadata/);
    await assert.rejects(prepareRemainingBatches(root,dest,await manifestDigest(root),[2]),/Invalid artwork metadata/);
    await assert.rejects(lstat(dest),{code:'ENOENT'});
  }
});

test('fractional commercial cents and artwork prices fail integer decoding before recovery writes',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  const commercial=soldPackage('A');
  commercial.sales[0].amount_cents=1.5;
  const artwork=pkg('A');
  artwork.artworks[0].fixed_price_cents=1.5;
  for(const bad of [commercial,artwork]) {
    const {root}=await fixture(t,[bad,pkg('B')]);
    const bytes=await readFile(join(root,'package-0001.json'));
    const digest=await manifestDigest(root);
    await assert.rejects(verifyArchiveMediaBatches(root),/^Error: Invalid integer JSON field$/);
    await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/^Error: Invalid integer JSON field$/);
    await assert.rejects(lstat(dest),{code:'ENOENT'});
    assert.deepEqual(await readFile(join(root,'package-0001.json')),bytes);
    assert.equal(await manifestDigest(root),digest);
  }
});

test('batch preflight preserves integer JSON spelling and refuses malformed excluded packages',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  for(const [from,to] of [
    ['"amount_cents":10000','"amount_cents":10000.0'],
    ['"amount_cents":10000','"amount_cents":10000.0000000000001'],
    ['"amount_cents":10000','"amount_cents":1e4'],
    ['[2000,3000,5000]','[2000.0,3000,5000]'],
    ['"shipping_cents":500','"shipping_cents":5e2'],
  ]) {
    const {root,manifest,save}=await fixture(t,[soldPackage('A'),pkg('B')]);
    const path=join(root,'package-0001.json');
    const before=await readFile(path,'utf8');
    assert.ok(before.includes(from));
    const bytes=Buffer.from(before.replace(from,to));
    await writeFile(path,bytes);
    Object.assign(manifest.packages[0],{bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    await save();
    await assert.rejects(verifyArchiveMediaBatches(root),/Invalid integer JSON field/);
    await assert.rejects(prepareRemainingBatches(root,dest,await manifestDigest(root),[2]),/Invalid integer JSON field/);
    await assert.rejects(lstat(dest),{code:'ENOENT'});
  }
});
test('batch preflight permits native floating dimensions but not floating manifest counts',async t=>{
  const p=pkg('A');p.artworks[0].width_cm=0.25;p.artworks[0].height_cm=20;
  const {root}=await fixture(t,[p]);
  assert.equal((await verifyArchiveMediaBatches(root)).artworks,1);
  const path=join(root,'manifest.json'),before=await readFile(path,'utf8');
  assert.ok(before.includes('"artworks":1'));
  await writeFile(path,before.replace('"artworks":1','"artworks":1e0'));
  await assert.rejects(verifyArchiveMediaBatches(root),/Invalid integer JSON field/);
});


test('batch verification and recovery reject UTF-8 BOM even with valid manifest hashes',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  for(const target of ['manifest.json','package-0001.json','package-0002.json']) {
    const {root,manifest,save}=await fixture(t);
    const path=join(root,target);
    const original=await readFile(path);
    const bytes=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),original]);
    await writeFile(path,bytes);
    if(target!=='manifest.json') {
      const entry=manifest.packages.find(row=>row.file===target);
      entry.bytes=bytes.length;
      entry.sha256=createHash('sha256').update(bytes).digest('hex');
      await save();
    }
    const digest=await manifestDigest(root);
    await assert.rejects(verifyArchiveMediaBatches(root),SyntaxError);
    await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),SyntaxError);
    await assert.rejects(lstat(dest),{code:'ENOENT'});
    assert.deepEqual(await readFile(path),bytes);
    assert.equal(await manifestDigest(root),digest);
  }
});

test('recovery rejects unpaired UTF-16 surrogates in commercial data before creating output',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const dest=join(parent,'remaining');
  for(const mutate of [
    p=>p.collectors[0].first_name='\ud800',
    p=>p.collectors[0].address='\udfff',
    p=>p.sales[0].notes='a\ud800b',
    p=>p.sales[0].receipts[0].reference='\udfff',
    p=>p.sales[0].receipts[0].notes='\ud800',
    p=>{p.sales[0].receipts=[];p.sales[0].installments=[
      {position:1,amount_cents:5000,due_date:'2025-04-01',notes:'\udfff'},
      {position:2,amount_cents:5000,due_date:'2025-05-01'}];}
  ]) {
    const bad=soldPackage('A');mutate(bad);
    const {root}=await fixture(t,[bad,pkg('B')]);
    const source=join(root,'package-0001.json'),bytes=await readFile(source);
    const digest=await manifestDigest(root);
    await assert.rejects(verifyArchiveMediaBatches(root),/Invalid commercial/);
    for(const selection of [[1],[2]]) {
      await assert.rejects(prepareRemainingBatches(root,dest,digest,selection),/Invalid commercial/);
      await assert.rejects(lstat(dest),{code:'ENOENT'});
    }
    assert.deepEqual(await readFile(source),bytes);
    assert.equal(await manifestDigest(root),digest);
  }
  const good=soldPackage('A','1','Synthetic \ud83c\udfa8');
  good.sales[0].notes='Città \ud83c\udfa8';
  good.sales[0].receipts[0].reference='\ud83c\udfa8';
  const {root}=await fixture(t,[good,pkg('B')]);
  assert.equal((await verifyArchiveMediaBatches(root)).sales,1);
  assert.equal((await prepareRemainingBatches(root,dest,await manifestDigest(root),[1])).sales,1);
});

test('recovery rechecks excluded packages after copying and cleans up unpublished output',async t=>{
  // Interpose only at the actual atomic hard-link publication, so the source
  // changes deterministically after initial verification and selected-file read.
  const {default:fs}=await import('node:fs/promises');
  const {syncBuiltinESMExports}=await import('node:module');
  const {basename,dirname}=await import('node:path');
  const realLink=fs.link;
  for(const scenario of ['normal','excluded-tamper','selected-tamper','extra-file','excluded-removed','manifest-tamper']) {
    const {root}=await fixture(t);
    const parent=await mkdtemp(join(tmpdir(),'repertica-recovery-'));
    t.after(()=>rm(parent,{recursive:true,force:true}));
    const dest=join(parent,'remaining');
    const paths=['package-0001.json','package-0002.json','manifest.json'];
    const originals=new Map(await Promise.all(paths.map(async name=>[name,await readFile(join(root,name))])));
    const expected=new Map(originals);
    const digest=await manifestDigest(root);
    let copied=0,manifestPublished=0;
    fs.link=async(from,to)=>{
      await realLink(from,to);
      if(basename(dirname(to))!=='remaining') return;
      if(basename(to)==='manifest.json') {manifestPublished++;return;}
      if(basename(to)!=='package-0001.json') return;
      copied++;
      if(scenario==='extra-file') {
        expected.set('extra.json',Buffer.from('{}'));
        await writeFile(join(root,'extra.json'),expected.get('extra.json'));
      } else if(scenario==='excluded-removed') {
        expected.delete(paths[0]);await unlink(join(root,paths[0]));
      } else if(scenario!=='normal') {
        const name=scenario==='excluded-tamper'?paths[0]:scenario==='selected-tamper'?paths[1]:paths[2];
        const bytes=Buffer.from(originals.get(name));bytes[0]=0x20;
        expected.set(name,bytes);await writeFile(join(root,name),bytes);
      }
    };
    syncBuiltinESMExports();
    try {
      if(scenario==='normal') {
        assert.equal((await prepareRemainingBatches(root,dest,digest,[2])).artworks,1);
        assert.deepEqual(await readFile(join(dest,'package-0001.json')),originals.get(paths[1]));
        assert.equal(manifestPublished,1);
      } else {
        await assert.rejects(prepareRemainingBatches(root,dest,digest,[2]),/integrity mismatch|directory contents|manifest changed/);
        assert.equal(manifestPublished,0,scenario);
        await assert.rejects(lstat(dest),{code:'ENOENT'});
      }
      assert.equal(copied,1,scenario);
      assert.deepEqual((await readdir(root)).sort(),[...expected.keys()].sort());
      for(const [name,bytes] of expected) assert.deepEqual(await readFile(join(root,name)),bytes,scenario);
    } finally {
      fs.link=realLink;syncBuiltinESMExports();
    }
  }
});

test('recovery checklist is source-only, ordered, pinned and excludes private fields',async t=>{
  const a=soldPackage('ART-42','buyer-42','Private Buyer','private@example.invalid');
  a.artworks[0].title='Private Title';
  a.sales[0].notes='Private note';
  const b=pkg('ART-43');
  b.artworks.push({code:'ART-44',title:'Private Title 2',status:'reserved'});
  const {root,manifest}=await fixture(t,[a,b]);
  const names=(await readdir(root)).sort();
  const before=await Promise.all(names.map(name=>readFile(join(root,name))));
  const checklist=await recoveryChecklist(root);
  assert.deepEqual(checklist,{source_only:true,manifest_digest:await manifestDigest(root),packages:[
    {package_number:1,sha256:manifest.packages[0].sha256,artworks:[{code:'ART-42',status:'sold',covers:0,gallery:0,sales:1,receipts:1,installments:0}],collectors:1,sales:1,photographs:0},
    {package_number:2,sha256:manifest.packages[1].sha256,artworks:[{code:'ART-43',status:'available',covers:0,gallery:0,sales:0,receipts:0,installments:0},{code:'ART-44',status:'reserved',covers:0,gallery:0,sales:0,receipts:0,installments:0}],collectors:0,sales:0,photographs:0}
  ]});
  assert.doesNotMatch(JSON.stringify(checklist),/Private|private@example|buyer-42|amount_cents|data_base64|confirmed_absent/);
  assert.deepEqual((await readdir(root)).sort(),names);
  assert.deepEqual(await Promise.all(names.map(name=>readFile(join(root,name)))),before);
});
test('recovery checklist refuses duplicate or changed packages without partial output',async t=>{
  const duplicate=await fixture(t,[pkg('ART-1'),pkg('art-1')]);
  await assert.rejects(recoveryChecklist(duplicate.root),/artwork code/);
  const {root}=await fixture(t);
  const path=join(root,'package-0002.json');
  const bytes=await readFile(path); bytes[0]=0x20;
  await writeFile(path,bytes);
  await assert.rejects(recoveryChecklist(root),/integrity/);
});
test('recovery checklist CLI emits one JSON report or fails without stdout',async t=>{
  const {spawnSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const cli=fileURLToPath(new URL('../scripts/verify-archive-media-batches.mjs',import.meta.url));
  const {root}=await fixture(t);
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  const good=run('--recovery-checklist',root);
  assert.equal(good.status,0,good.stderr);
  assert.deepEqual(JSON.parse(good.stdout),await recoveryChecklist(root));
  assert.equal(good.stderr,'');
  for(const args of [[],[root,'extra']]){
    const bad=run('--recovery-checklist',...args);
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
  }
  await unlink(join(root,'package-0002.json'));
  const bad=run('--recovery-checklist',root);
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
});

test('recovery checklist counts each artwork’s expected media and commercial rows independently',async t=>{
  const a=soldPackage('ART-1','buyer-1','Synthetic One');
  const b=soldPackage('ART-2','buyer-2','Synthetic Two');
  b.sales[0].receipts=[];
  b.sales[0].installments=[
    {position:1,amount_cents:5000,due_date:'2025-04-01'},
    {position:2,amount_cents:5000,due_date:'2025-05-01'}
  ];
  a.sales[0].receipts.push({amount_cents:1000,method:'cash',received_at:'2025-03-06',reference:'Private ref'});
  a.artworks.push(...b.artworks,{code:'ART-3',title:'Private Title',status:'available'});
  a.collectors.push(...b.collectors);a.sales.push(...b.sales);
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=','base64');
  const photo=artwork_code=>({artwork_code,sha256:createHash('sha256').update(bytes).digest('hex'),data_base64:bytes.toString('base64')});
  a.covers=[photo('ART-1'),photo('ART-3')];
  a.gallery=[{...photo('ART-1'),position:1,caption:'Private caption'},{...photo('ART-1'),position:2},{...photo('ART-2'),position:1}];
  const {root}=await fixture(t,[a,pkg('ART-4')]);
  const files=(await readdir(root)).sort();
  const before=await Promise.all(files.map(name=>readFile(join(root,name))));
  const report=await recoveryChecklist(root);
  assert.equal(report.source_only,true);
  assert.deepEqual(report.packages[0].artworks,[
    {code:'ART-1',status:'sold',covers:1,gallery:2,sales:1,receipts:2,installments:0},
    {code:'ART-2',status:'sold',covers:0,gallery:1,sales:1,receipts:0,installments:2},
    {code:'ART-3',status:'available',covers:1,gallery:0,sales:0,receipts:0,installments:0}
  ]);
  assert.equal(report.packages[0].photographs,5);
  assert.deepEqual(report.packages[1].artworks,[{code:'ART-4',status:'available',covers:0,gallery:0,sales:0,receipts:0,installments:0}]);
  assert.doesNotMatch(JSON.stringify(report),/Private|Synthetic|buyer-|amount_cents|data_base64|collector_key|confirmed_absent/);
  assert.deepEqual((await readdir(root)).sort(),files);
  assert.deepEqual(await Promise.all(files.map(name=>readFile(join(root,name)))),before);
});
