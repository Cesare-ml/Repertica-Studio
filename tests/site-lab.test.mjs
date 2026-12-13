import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
const read = name => readFileSync(new URL('../'+name, import.meta.url), 'utf8');
const rust = name => read('src-tauri/src/'+name+'.rs');

test('the bundled site lab uses a distinct profile, WebView, and credentials in debug only',()=>{
  const cfg=JSON.parse(read('src-tauri/tauri.site-lab.conf.json'));
  const standard=JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.notEqual(cfg.identifier,standard.identifier);
  assert.equal(cfg.identifier,'it.repertica.studio.sitelab');
  assert.equal(cfg.build.frontendDist,'../site-lab/ui');
  assert.equal(cfg.build.devUrl,null);
  assert.equal(cfg.bundle.active,false);
  assert.equal(cfg.bundle.createUpdaterArtifacts,false);
  assert.equal(cfg.app.windows.length,1);
  assert.equal(cfg.app.windows[0].label,'site-lab');
  assert.equal(cfg.app.windows[0].devtools,false);
  assert.deepEqual(cfg.app.security.capabilities[0].permissions,[]);
  assert.ok(!cfg.app.security.csp.includes('unsafe-inline'));
  assert.match(rust('lib'),/feature = "site-lab", any\(not\(debug_assertions\), feature = "preview"\)\)\)\]\s*compile_error!/);
  assert.match(rust('main'),/#\[cfg\(not\(feature = "site-lab"\)\)\]\s*fn main/);
  assert.match(rust('auction_device_session'), /repertica-studio-lab-session-v1/);
  assert.match(rust('site_pilot'), /repertica-studio-lab-site-v1/);
  assert.match(JSON.parse(read('package.json')).scripts['site:lab'],/--debug --no-bundle --features site-lab/);
});

test('only the six private lab commands are registered and no other service starts',()=>{
  const file=rust('site_lab');
  const list=file.split('.invoke_handler(tauri::generate_handler![')[1].split('])')[0];
  assert.deepEqual(list.split(',').map(x=>x.trim()).filter(Boolean),[
    'auction_online::auction_connection_status','auction_online::auction_sign_in',
    'auction_online::auction_sign_out','site_pilot::site_pilot',
    'lab_samples::lab_samples','lab_samples::lab_variation'
  ]);
  assert.doesNotMatch(file,/\.plugin\(|::start\(|mcp::|\.open_management\(|auction_api_request/);
  assert.match(rust('auction_online'), /feature = "site-lab"\) && \(method != "GET" \|\| target != "\/api\/artist\/test-capability"/);
  const transport=rust('site_pilot').split('async fn transport(')[1].split('async fn exchange(')[0];
  assert.ok(transport.indexOf('site_lab::destination(')>=0);
  assert.ok(transport.indexOf('site_lab::destination(')<transport.indexOf('to_socket_addrs'));
  assert.equal(rust('lab_samples').match(/site_pilot::lab_access\(/g)?.length,2);
});

test('lab webview embeds only local assets and does not keep a browser copy of the key',()=>{
  assert.deepEqual(readdirSync(new URL('../site-lab/ui',import.meta.url)).sort(),['app.js','index.html','style.css']);
  const ui=read('site-lab/ui/app.js');
  assert.doesNotMatch(ui,/innerHTML|localStorage|sessionStorage|console\.|\bfetch\(|XMLHttpRequest|WebSocket|navigator\.clipboard|document\.cookie/);
  assert.ok(ui.includes("art.heightCm+' × '+art.widthCm"), "Height precedes width in both Studio and the portfolio");
  assert.match(ui,/password\.value = ''/);
  assert.match(read('site-lab/ui/index.html'),/src="\.\/app\.js"/);
  assert.ok(ui.indexOf("await pilot({action:'status'})") < ui.indexOf("await invoke('lab_samples'"));
});
