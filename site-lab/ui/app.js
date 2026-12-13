// Standalone development webview. The native pilot enforces tester identity,
// checks the destination and owns the queue, credentials and publication state.
const words = {
  intro: ['Accesso riservato', 'Restricted access'],
  login: ['Accedi a Repertica', 'Sign in to Repertica'],
  logout: ['Esci', 'Sign out'],
  welcome: [
    'Usa l’account abilitato alla prova. Completa l’accesso nel browser, poi torna qui.',
    'Use the account approved for testing. Sign in with your browser and then return here.'
  ],
  denied: ['Accesso non disponibile. Verifica l’account e la connessione.', 'Access unavailable. Check your account and connection.'],
  retry: ['Riprova', 'Retry'],
  working: ['Operazione in corso…', 'Working…'],
  browser: ['Completa l’accesso nel browser.', 'Complete sign-in in your browser.'],
  title: ['Il mio sito web', 'My website'],
  caption: [
    'Archivio di prova con due opere fittizie. Le modifiche restano separate dal tuo archivio personale.',
    'Test archive with two sample works. Changes stay separate from your personal archive.'
  ],
  address: ['Indirizzo del portfolio', 'Portfolio address'],
  token: ['Chiave di pubblicazione', 'Publishing key'],
  hint: [
    'Copia dal pannello privato l’indirizzo e la chiave. Studio conserva la chiave nel portachiavi di sistema.',
    'Copy the address and key from the private panel. Studio saves the key in your system keychain.'
  ],
  connect: ['Verifica e collega', 'Verify and connect'],
  transfer: ['Controlla il destinatario prima di inviare la chiave.', 'Check the destination before sending the key.'],
  disconnect: ['Scollega', 'Disconnect'],
  disconnectHint: [
    'Le opere pubblicate resteranno visibili. Per ritirarle, portale offline e attendi lo stato «Privata» prima di scollegare il sito.',
    'Published works will stay visible. To withdraw them, take them offline and wait for “Private” before disconnecting.'
  ],
  sync: ['Sincronizza ora', 'Sync now'],
  preview: ['Anteprima locale', 'Local preview'],
  private: ['Privata', 'Private'],
  published: ['Pubblicata', 'Published'],
  'pending-publish': ['Pubblicazione in attesa', 'Publication pending'],
  'pending-remove': ['Ritiro in attesa', 'Withdrawal pending'],
  pending: ['Le modifiche sono in coda. Il sito potrebbe mostrare ancora la versione precedente.',
    'Changes are queued. The site may still show the previous version.'],
  conflict: ['Conflitto', 'Conflict'],
  conflictHint: ['Questa azione sostituirà la versione più recente sul sito.', 'This action will override the newer website version.'],
  invalid: ['Opera non valida', 'Invalid artwork'],
  change: ['Varia titolo', 'Vary title'],
  publish: ['Pubblica', 'Publish'],
  save: ['Aggiorna', 'Update'],
  offline: ['Porta offline', 'Take offline'],
  remove: ['Ritirare questa opera dal portfolio?', 'Withdraw this work from the portfolio?'],
  toggle: ['La variante del titolo verrà inviata anche al sito.', 'The title change will also be sent to the site.'],
  review: [
    'Sul sito appariranno la copertina, il titolo, l’anno, la tecnica, il supporto e le misure. Le variazioni del titolo si sincronizzeranno mentre l’opera è selezionata.',
    'The site will show the cover, title, year, medium, support and dimensions. Title changes sync while the work is selected.'
  ],
  collections: ['Collezioni facoltative · fino a 8', 'Optional collections · up to 8'],
  cancel: ['Annulla', 'Cancel'],
  failure: ['Operazione non confermata. Verifica la connessione e riprova.', 'Action unconfirmed. Check your connection and retry.'],
  invalid_site: ['Controlla l’indirizzo HTTPS del portfolio di prova e la chiave di 64 caratteri.',
    'Check the test portfolio HTTPS address and the 64-character key.'],
  site_unauthorized: ['Chiave rifiutata. Se il sito è collegato, scollegalo e ricollegalo allo stesso indirizzo con una nuova chiave.',
    'Key rejected. If connected, disconnect and reconnect the same address with a new key.'],
  site_recovery: ['Il sito contiene opere sconosciute a questo archivio. Controlla il collegamento originale.',
    'The site contains works unknown to this archive. Check the original connection.'],
  storage: ['Controlla il portachiavi di sistema e l’archivio di prova.', 'Check the system keychain and test archive.'],
};
const collections = ['Laguna', 'Colli', 'Luce', 'Terra', 'Acqua', 'Orizzonti', 'Studi', '2026'];
const $ = selector => document.querySelector(selector);
const page = $('#workspace'), modal = $('dialog'), notice = $('#feedback');
let language = navigator.language.toLowerCase().startsWith('it') ? 'it' : 'en';
const t = key => words[key][language === 'it' ? 0 : 1];
const invoke = (...args) => window.__TAURI__.core.invoke(...args);
const pilot = request => invoke('site_pilot', {request});
let signed = false, busy = false, snapshot, samples = [], message, expiry, retry, attempts = 0, epoch = 0;
const linked = () => !!snapshot?.origin;
const pending = () => snapshot?.rows.some(row => row.state.startsWith('pending-'));
const rowOf = art => snapshot.rows.find(row => row.artworkId === art.id);
const destination = input => {
  const clean = input.trim().toLowerCase().replace(/\/$/, '');
  return /^https:\/\/stage-portfolio\.(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(clean) ? clean : '';
};
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(key, action, cls) {
  const node = el('button', t(key), cls);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function clear() {
  epoch++;
  clearTimeout(expiry);
  clearTimeout(retry);
  attempts = 0;
  snapshot = undefined;
  samples = [];
  if (modal.open) modal.close();
  page.replaceChildren();
}
function accept(data, renew = false) {
  if (!data?.session || !Array.isArray(data.rows) || (data.origin !== null && !destination(data.origin))
    || data.rows.some(row => !['private','published','pending-publish','pending-remove','invalid','conflict'].includes(row.state))) {
    throw 'session_changed';
  }
  if (renew) {
    clearTimeout(expiry);
    expiry = setTimeout(() => {clear(); message = 'denied'; render();}, 295000);
  }
  snapshot = data;
  if (data.error) throw data.error;
}
function failure(code) {
  if (['pilot_denied','sign_in_required','session_changed','site_link_changed'].includes(code)) {
    clear();
    return 'denied';
  }
  if (['storage_unavailable','site_queue_unavailable','lab_archive_invalid'].includes(code)) return 'storage';
  if (['invalid_artwork','artwork_not_found'].includes(code)) return 'invalid';
  if (['site_unauthorized','site_recovery','invalid_site'].includes(code)) return code;
  return 'failure';
}
async function run(task, progress = 'working') {
  if (busy || modal.open) return;
  const current = epoch;
  busy = true;
  clearTimeout(retry);
  notice.className = '';
  notice.textContent = t(progress);
  document.querySelectorAll('header button,main button,main input').forEach(node => node.disabled = true);
  message = '';
  try {
    await task();
    attempts = 0;
  } catch (code) {
    if (epoch === current) {
      message = failure(code);
      if (message === 'failure' && linked() && pending() && attempts < 2) {
        retry = setTimeout(() => run(sync), [15000, 45000][attempts++]);
      }
    }
  } finally {
    if (epoch !== current) clear();
    busy = false;
    render();
  }
}
async function session(command) {
  const status = await invoke(command);
  signed = status?.signedIn === true;
  if (!status?.available) throw 'pilot_denied';
  if (!signed) return;
  const data = await pilot({action:'status'});
  const works = await invoke('lab_samples', {session:data.session});
  if (!Array.isArray(works) || works.length !== 2 ||
    works.some(art => !art.id || !art.image?.startsWith('data:image/jpeg;base64,'))) throw 'lab_archive_invalid';
  samples = works;
  accept(data, true);
  if (linked() && pending()) await sync();
}
function sign(command = 'auction_connection_status') {
  if (busy) return;
  clear();
  return run(() => session(command), command === 'auction_sign_in' ? 'browser' : 'working');
}
async function act(action, fields = {}) {
  if (!snapshot) throw 'session_changed';
  const current = epoch;
  const result = await pilot({action,session:snapshot.session,...fields});
  if (current !== epoch) throw 'session_changed';
  accept(result, ['sync','connect'].includes(action));
}
const sync = () => act('sync');
function ask(key, title, text, perform, initial) {
  const current = epoch;
  $('#heading').textContent = title;
  const details = $('#details');
  details.replaceChildren(el('p', text));
  const boxes = [];
  if (initial) {
    const group = el('fieldset');
    group.append(el('legend', t('collections')));
    for (const name of collections) {
      const label = el('label'), input = el('input');
      input.type = 'checkbox';
      input.value = name;
      input.checked = initial.includes(name);
      boxes.push(input);
      label.append(input, name);
      group.append(label);
    }
    details.append(group);
  }
  const confirm = $('#confirm');
  confirm.textContent = t(key);
  confirm.className = ['disconnect','offline'].includes(key) ? 'warn' : '';
  $('#cancel').textContent = t('cancel');
  $('#cancel').onclick = () => modal.close();
  confirm.onclick = () => {
    modal.close();
    if (current === epoch) void run(() => perform(boxes.filter(box => box.checked).map(box => box.value)));
  };
  modal.onclose = () => {confirm.onclick = null; details.replaceChildren();};
  modal.showModal();
}
function connectBox() {
  const block = el('div', undefined, 'connection');
  if (linked()) {
    const target = el('div'), buttons = el('div', undefined, 'actions');
    target.append(el('b',t('address')),el('p',snapshot.origin));
    buttons.append(button(message ? 'retry' : 'sync', () => run(sync)),
      button('disconnect', () => ask('disconnect', t('disconnect'), t('disconnectHint'), () => act('disconnect')), 'outline'));
    block.append(target, buttons);
    return block;
  }
  const fields = el('div',undefined,'fields');
  function field(key,type) {
    const label = el('label', t(key)), input = el('input');
    input.type = type;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    label.append(input);
    fields.append(label);
    return input;
  }
  const address = field('address','url'), password = field('token','password');
  function connect() {
    const origin = destination(address.value);
    const token = password.value.trim();
    password.value = '';
    if (!origin || !/^[a-f0-9]{64}$/.test(token)) {
      notice.className = 'error';
      notice.textContent = t('invalid_site');
      return;
    }
    ask('connect', t('connect'), t('transfer')+'\n'+origin, async () => {
      await act('connect',{origin,token});
      if (pending()) await sync();
    });
  }
  password.addEventListener('keydown', event => {if (event.key === 'Enter') connect();});
  fields.append(button('connect', connect));
  block.append(fields,el('p',t('hint')));
  return block;
}
function card(art) {
  const node = el('article',undefined,'card'), image = el('img'), info = el('div');
  image.src = art.image;
  image.alt = art.title;
  const row = rowOf(art);
  const state = linked() ? row?.state ?? 'private' : 'preview';
  const heading = el('div',undefined,'identity'), badge = el('span',t(state),'badge');
  badge.dataset.state = state;
  heading.append(el('h3',art.title),badge);
  const medium = language==='en' && art.technique==='Studio digitale' && art.support==='Carta'
    ? 'Digital study on paper' : [art.technique,art.support].join(' · ');
  info.append(heading,el('p',[art.year,medium,art.heightCm+' × '+art.widthCm+' cm'].join(' · ')));
  const groups = row?.options?.collections ?? [];
  if (groups.length) info.append(el('p',groups.join(' · ')));
  if (linked()) {
    const actions = el('div',undefined,'actions');
    const warning = state==='conflict' ? '\n'+t('conflictHint') : '';
    const commit = async options => {
      await act('set',{artworkId:art.id,options});
      await sync();
    };
    const label = row?.visible ? 'save' : 'publish';
    actions.append(button(label, () => ask(label, art.title, t('review')+warning, selected => commit({
      includeDescription:false,includeGallery:false,includeStatus:false,includeTranslations:false,
      includePrice:false,collections:selected
    }), groups)));
    if (row?.visible || state==='conflict') {
      actions.append(button('offline', () => ask('offline',art.title,t('remove')+warning,() => commit(null)),'outline'));
    }
    const vary = async () => {
      samples = await invoke('lab_variation',{session:snapshot.session,artworkId:art.id});
      if (row?.visible) await sync();
    };
    if (state !== 'conflict') actions.append(button('change', () => row?.visible
      ? ask('change', art.title, t('toggle'), vary) : run(vary),'outline'));
    info.append(actions);
  }
  node.append(image,info);
  return node;
}
function render() {
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll('[data-lang]')) {
    node.setAttribute('aria-pressed', String(node.dataset.lang === language));
    node.disabled = busy;
  }
  $('#logout').textContent = t('logout');
  $('#logout').hidden = !signed;
  $('#logout').disabled = busy;
  notice.className = message ? 'error' : '';
  notice.textContent = message ? t(message) : pending() ? t('pending') : '';
  page.replaceChildren();
  if (!snapshot || busy) {
    const gate = el('div',undefined,'gate');
    const actions = el('div',undefined,'actions');
    if (!signed) actions.append(button('login', () => sign('auction_sign_in')));
    if (signed || message) actions.append(button('retry', () => sign(),'outline'));
    gate.append(el('h1', t('intro')),el('p',t(signed ? 'denied' : 'welcome')),actions);
    page.append(gate);
    return;
  }
  const grid = el('div',undefined,'grid');
  grid.append(...samples.map(card));
  page.append(el('h1',t('title')),el('p',t('caption')),connectBox(),grid);
}
document.querySelectorAll('[data-lang]').forEach(node => node.addEventListener('click',() => {
  language = node.dataset.lang;
  render();
}));
$('#logout').onclick = () => sign('auction_sign_out');
window.addEventListener('pagehide', clear);
window.addEventListener('pageshow', e => {if (e.persisted) sign();});
void sign();
