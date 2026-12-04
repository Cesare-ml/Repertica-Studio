// Narrow publication gate: only the verified draft may be changed.
const repo='Cesare-ml/Repertica-Studio',api=`https://api.github.com/repos/${repo}`;
const tag='v0.1.23',sha='d44613bbc2f0070ce05f61829d483a4c95878c40';
const base='b3dfaa6134927db7ac716047ef2b5c6be4cd2a6b',previous='032c7bf0f1534c45df35667880207b4c2a6d137e';
const token=process.env.GITHUB_TOKEN;if(!token)throw Error('Missing workflow token');
const headers={Authorization:`Bearer ${token}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'repertica-publish-verified'};
async function read(endpoint){const r=await fetch(api+endpoint,{headers,redirect:'error'});if(!r.ok)throw Error(`Read failed: HTTP ${r.status}`);return r.json();}
const expected={
  'latest.json':'aca9d764e69def6fc230f4139c6a24207fa392394175acc360745a175154e99b',
  'Repertica.Studio_0.1.23_aarch64.dmg':'e69ef869bcf5e9a2a9be56a859d0c6e0bdab0fcaf3d11b46e54ae76696113145',
  'Repertica.Studio_0.1.23_x64-setup.exe':'10fa452512fbc3ae6450a6720f999251025ad2cc80f1c1c8dae0f60db278897b',
  'Repertica.Studio_0.1.23_x64-setup.exe.sig':'0f446432af0e6e307f544a0bee5d3bafe0874485f6d655bc16d6d1e6a86baaa9',
  'Repertica.Studio_0.1.23_x64.dmg':'7a732a72d330c543ca6cc3544592725950db43fbdc2d47fe33481223785f1545',
  'Repertica.Studio_0.1.23_x64_en-US.msi':'783839e9b559c4c0e2f1beebe1af954aaaa9391ab9d73c66eb767f1dd6917ff8',
  'Repertica.Studio_0.1.23_x64_en-US.msi.sig':'52abf98588ff4f63bfde6d5cf0a03f9a9c994408d895822634e20b65fab19b95',
  'Repertica.Studio_aarch64.app.tar.gz':'9abe4bc307d22023c77d2df1af684f043c2ce89c87f118647a758e50af266d9b',
  'Repertica.Studio_aarch64.app.tar.gz.sig':'7e41d984d094f8571d310e45323ad5b101aec4fa6229dfd5125e1c10a3e0a4f3',
  'Repertica.Studio_x64.app.tar.gz':'42623c61238666083ccf76c0209fff83e56ca5fe7d5e06055c04ebea53ec9ec6',
  'Repertica.Studio_x64.app.tar.gz.sig':'f447cb3872b8319c361600a3e0baf8eaaa3e3d19b58fc556dd9e726d8a40bd4d',
};
const [latest,main,ref,refs,releases,ci,build,verification,branch]=await Promise.all([
  read('/releases/latest'),read('/branches/main'),read(`/git/ref/tags/${tag}`),read('/git/matching-refs/tags/v'),
  read('/releases?per_page=100'),read('/actions/runs/47222228463'),read('/actions/runs/47223121831'),
  read('/actions/runs/47320591145'),read('/branches/codex/studio-gallery-session-main'),
]);
if(latest.tag_name!=='v0.1.22'||main.commit.sha!==base||ref.object.type!=='commit'||ref.object.sha!==sha||branch.commit.sha!==sha)throw Error('Release, main, tag or reviewed branch changed');
const greater=refs.some(r=>{const m=/^refs\/tags\/v(\d+)\.(\d+)\.(\d+)$/.exec(r.ref);return m&&(+m[1]>0||+m[2]>1||(+m[2]===1&&+m[3]>23));});
if(greater)throw Error('A newer tag exists');
for(const [run,expectedHead] of [[ci,sha],[build,sha],[verification,'bf34efc863627f7c5f5f67403af17809ac87d0f8']])
  if(run.status!=='completed'||run.conclusion!=='success'||run.head_sha!==expectedHead)throw Error('A required verification is no longer successful');
const matches=releases.filter(r=>r.tag_name===tag);
if(matches.length!==1||matches[0].id!==468470410||!matches[0].draft||matches[0].prerelease)throw Error('Draft release changed');
const release=matches[0];
if(release.assets.length!==Object.keys(expected).length||new Set(release.assets.map(a=>a.name)).size!==release.assets.length||release.assets.some(a=>a.state!=='uploaded'||a.digest!==`sha256:${expected[a.name]}`))throw Error('Release assets changed');
for(const parent of [base,previous]){const comparison=await read(`/compare/${parent}...${sha}`);if(comparison.status!=='ahead'||comparison.behind_by!==0)throw Error('The tag does not contain a required base');}
const last=await read('/releases/latest');if(last.tag_name!=='v0.1.22')throw Error('A release appeared during verification');
if(process.env.REPERTICA_VERIFY_ONLY==='1'){console.log('Publication gate passed without writing.');process.exit(0);}
const body=`## Novità\n\n- Gestisci la copertina e le fotografie delle aste pubblicate, oppure aggiornale dall’archivio. Le modifiche conservano le offerte e rispettano le autorizzazioni delle immagini.\n- Le richieste restano recuperabili se la connessione o l’account cambiano durante l’operazione.\n- Gli account abilitati possono controllare lo stato di pubblicazione delle opere sul sito artista.\n\nLe aste con offerte ricevute consentono l’aggiunta di fotografie; la sostituzione della copertina e la rimozione delle immagini già pubblicate sono limitate. Le immagini collegate a Studio Online richiedono le relative autorizzazioni.\n\nCompatibile con gli archivi di schema 30.`;
const response=await fetch(`${api}/releases/${release.id}`,{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({draft:false,prerelease:false,make_latest:'true',body}),redirect:'error'});
if(!response.ok)throw Error(`Publication response HTTP ${response.status}; inspect release state before retrying`);
const published=await response.json();if(published.draft||published.tag_name!==tag||published.id!==release.id)throw Error('Unexpected publication response; inspect release state');
console.log(`Published ${tag} from ${sha}; no other release or branch was modified.`);
