import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as mailSync from '../src/app/mail-sync.ts';
import * as mailI18n from '../src/app/mail-i18n.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('mailbox remains independent from newsletter platform and server-side credentials', () => {
  const rust = read('src-tauri/src/business_mail.rs');
  const app = read('src/app/app.component.html');
  const lib = read('src-tauri/src/lib.rs');
  const api = read('src/app/api.ts');
  assert.match(app, /<rp-business-mail/);
  for (const cmd of [
    'mail_list_accounts', 'mail_save_account', 'mail_remove_account', 'mail_test_account',
    'mail_list_folders', 'mail_list_messages', 'mail_search_messages', 'mail_read_message', 'mail_open_link', 'mail_save_attachment',
    'mail_list_drafts', 'mail_save_draft', 'mail_remove_draft', 'mail_send'
  ]) {
    assert.ok(lib.includes('business_mail::' + cmd), cmd);
    assert.ok(api.includes("'" + cmd + "'"), cmd);
  }
  assert.match(rust, /KEYRING_SERVICE/);
  assert.match(rust, /keyring::/);
  assert.match(rust, /imap::Client::new\(secured\)/, 'IMAP over TLS, connected with timeouts');
  assert.match(rust, /connect_timeout/);
  assert.match(rust, /connection\.starttls\(&tls, &hello\)/, 'port 587 requires STARTTLS');
  assert.match(rust, /\(account\.smtp_port == 465\)\.then_some\(&tls\)/, 'port 465 starts with TLS');
  assert.match(rust, /if !connection\.is_encrypted\(\)/, 'SMTP authentication requires encryption');
  assert.match(rust, /BODY.PEEK/);
  assert.match(rust, /examine\(&folder\)/);
  assert.doesNotMatch(rust, /http:\/\//);
});
test('migration stores account configuration and local drafts but never a password column', () => {
  const db = read('src-tauri/src/db.rs');
  const rust = read('src-tauri/src/business_mail.rs');
  assert.match(db, /SCHEMA_VERSION: i64 = (1[6-9]|[2-9]\d)/, 'the mail tables exist from schema 16 on');
  assert.match(db, /CREATE TABLE IF NOT EXISTS mail_accounts/);
  assert.match(db, /CREATE TABLE IF NOT EXISTS mail_drafts/);
  assert.match(db, /references mail_accounts/i);
  const mailMigration = db.slice(db.indexOf('if version < 16 {'), db.indexOf('if version < 17 {') > 0 ? db.indexOf('if version < 17 {') : db.indexOf('// Certificates are append-only'));
  assert.doesNotMatch(mailMigration, /password|secret/i);
  const accountBody = rust.slice(rust.indexOf('pub struct MailAccount {'),rust.indexOf('pub struct MailAccountInput'));
  assert.doesNotMatch(accountBody,/password|secret/i);
  assert.match(rust, /pub struct MailAccountInput/);
  assert.match(rust,/set_password/);
  assert.match(rust,/get_password/);
});
test('every new email label has an English fallback and translations', () => {
  const src = read('src/app/business-mail.component.ts');
  const html = read('src/app/business-mail.component.html');
  const dict = read('src/app/mail-i18n.ts');
  const keys = [...new Set(
    [...src.matchAll(/\bt\('([^']+)'\)/g),...html.matchAll(/\bt\('([^']+)'\)/g)]
      .map(m => m[1])
  )];
  for (const k of keys) {
    assert.ok(dict.includes(JSON.stringify(k)+':') ||
      dict.includes("'" + k + "':"), 'Missing email translation: ' + k);
  }
  const main = read('src/app/i18n.ts');
  // The section is simply called "Posta" (Mail) in every language.
  for (const label of ['"Posta": "Mail"','"Posta": "Correo"','"Posta": "Courrier"','"Posta": "E-Mail"'])
    assert.ok(main.includes(label),label);
  assert.ok(!main.includes('Posta professionale'), 'the old name is gone');
});
test('mail UI requires explicit send confirmation and renders HTML inside the script-disabled mail reader', () => {
  const src = read('src/app/business-mail.component.ts');
  const html = read('src/app/business-mail.component.html');
  const preview = read('src/app/mail-html.component.ts');
  const renderer = read('src/app/mail-html.ts');
  assert.match(src,/await confirmed\(this\.t\('Send this email now/);
  assert.match(src,/confirm:true/);
  assert.match(html,/type="password"/);
  assert.match(html,/\{\{msg\.body \|\|/);
  assert.doesNotMatch(html,/\[innerHTML\]/);
  assert.match(html, /<rp-mail-html/);
  assert.match(preview, /sandbox="allow-same-origin"/);
  assert.doesNotMatch(preview, /allow-scripts|allow-top-navigation|allow-forms|allow-popups/);
  assert.match(renderer, /default-src 'none'; img-src data:/);
  assert.match(renderer, /element\.setAttribute\('href', 'about:srcdoc#'\)/);
  assert.match(src,/mailSaveDraft/);
  assert.match(src,/hasUnsavedComposer/);
  assert.match(src,/mailReadMessage/);
});

function mailComponent(api, confirmed = async () => true, dialogs = {}) {
  const listeners = new Map();
  const decorator = () => () => undefined;
  const imports = {
    '@angular/core': { Component: decorator, Input: decorator, Output: decorator, EventEmitter: class { emit() {} } },
    '@angular/common': {},
    '@angular/forms': {},
    '@tauri-apps/api/event': { listen: async (name, handler) => {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    } },
    '@tauri-apps/plugin-dialog': dialogs,
    './api': { api },
    './confirm-dialog': { confirmed },
    './image-drop.directive': {},
    './mail-icons': {},
    './mail-html.component': {},
    './mail-sync': mailSync,
    './mail-i18n': mailI18n,
  };
  const compiled = ts.transpileModule(read('src/app/business-mail.component.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  }, exports);
  return {
    component: new exports.BusinessMailComponent({ detectChanges() {} }),
    emit(name, payload) { listeners.get(name)?.({ payload }); },
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const row = folder => ({ folder, uid: 3, uid_validity: 11, subject: folder, from: '', date: '', seen: false, flagged: false, size: 12 });
const detail = header => ({ header, reply_to: [], to_addresses: [], message_id: null, references: [], body: header.subject,
  html: null, inline_images: [], attachment_count: 0, attachments: [], preview_limited: false });
const listing = folder => ({ folder, uid_validity: 11, exists: 1, has_older: false, items: [row(folder)] });

const page = (uids, hasOlder = true, validity = 11) => ({
  folder: 'INBOX', uid_validity: validity, exists: 100, has_older: hasOlder,
  items: uids.map(uid => ({ ...row('INBOX'), uid, uid_validity: validity })),
});

test('message history keeps overlapping pages through a refresh and drops an outdated cursor', () => {
  const first = page([106, 105, 104]);
  const loaded = mailSync.appendOlderMail(first, page([103, 102, 101], false));
  assert.deepEqual(loaded.items.map(item => item.uid), [106, 105, 104, 103, 102, 101]);
  assert.equal(loaded.has_older, false);
  const refreshed = mailSync.refreshRecentMail(loaded, page([108, 107, 106]));
  assert.deepEqual(refreshed.items.map(item => item.uid), [108, 107, 106, 105, 104, 103, 102, 101]);
  assert.equal(refreshed.has_older, false);
  const gap = page([134, 133, 132]);
  assert.equal(mailSync.refreshRecentMail(loaded, gap), gap);
  const recreated = page([106, 105, 104], true, 12);
  assert.equal(mailSync.refreshRecentMail(loaded, recreated), recreated);
  assert.equal(mailSync.appendOlderMail(loaded, page([103], true, 12)), null);
});

test('loading older messages survives a new-mail refresh while keeping the message cursor', async () => {
  const pending = deferred();
  const requests = [];
  const { component } = mailComponent({
    mailListMessages: (_account, folder, cursor) => {
      requests.push({ folder, cursor });
      return cursor ? pending.promise : Promise.resolve(page([106, 105, 104]));
    },
    mailOverview: async () => ({ folders: [], listing: page([107, 106, 105]) }),
  });
  component.selectedId = 'older-list-account';
  await component.openFolder('INBOX');
  const loading = component.loadOlder();
  assert.equal(component.loadingOlder, true);
  await component.loadOlder();
  await component.autoRefresh(true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].cursor, { before_uid: 104, uid_validity: 11 });
  pending.resolve(page([103, 102], false));
  await loading;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(component.listing.items.map(item => item.uid), [107, 106, 105, 104, 103, 102]);
  assert.equal(component.loadingOlder, false);
});

test('folder search can find messages outside the loaded page and page through its own results', async () => {
  const searches = [];
  const { component } = mailComponent({
    mailListMessages: async () => page([106, 105, 104]),
    mailSearchMessages: async (account, folder, query, cursor) => {
      searches.push({ account, folder, query, cursor });
      if (cursor) return { ...page([11], false), exists: 1 };
      return { ...page([80, 31]), exists: 3 };
    },
  });
  component.selectedId = 'search-account';
  await component.openFolder('INBOX');
  component.setSearchQuery('Rossi');
  assert.equal(component.visibleItems.length, 0);
  await component.searchFolder();
  assert.deepEqual(component.visibleItems.map(item => item.uid), [80, 31]);
  assert.equal(component.displayedListing.exists, 3);
  await component.loadOlder();
  assert.deepEqual(searches[1], {
    account: 'search-account', folder: 'INBOX', query: 'Rossi', cursor: { before_uid: 31, uid_validity: 11 },
  });
  assert.deepEqual(component.visibleItems.map(item => item.uid), [80, 31, 11]);
  assert.equal(component.displayedListing.has_older, false);
  component.setSearchQuery('');
  assert.deepEqual(component.visibleItems.map(item => item.uid), [106, 105, 104]);
});

test('a late search response cannot restore results after the search is cleared', async () => {
  const pending = deferred();
  const { component } = mailComponent({ mailSearchMessages: () => pending.promise });
  component.selectedId = 'search-account-late';
  component.listing = page([106, 105, 104]);
  component.setSearchQuery('Catalogo');
  const running = component.searchFolder();
  component.setSearchQuery('');
  pending.resolve(page([83, 47]));
  await running;
  assert.equal(component.searchResults, null);
  assert.deepEqual(component.visibleItems.map(item => item.uid), [106, 105, 104]);
});

test('saving an attachment uses the chosen destination and the selected message identity', async () => {
  const receipt = { part: [2], name: 'Catalogo.pdf' };
  const header = { ...row('INBOX'), seen: true };
  const destinations = [null, 'C:/Fixture/Catalogo.pdf'];
  const downloads = [], options = [];
  const { component } = mailComponent({
    mailReadMessage: async () => ({ ...detail(header), attachment_count: 1, attachments: [receipt] }),
    mailSaveAttachment: async input => { downloads.push(input); },
  }, undefined, {
    save: async config => { options.push(config); return destinations.shift(); },
  });
  component.accounts = [{ id: 'attachment-account', updated_at: 'revision' }];
  component.selectedId = 'attachment-account';
  await component.read(header);
  await component.saveAttachment(receipt);
  assert.equal(downloads.length, 0);
  await component.saveAttachment(receipt);
  assert.equal(options[1].defaultPath, 'Catalogo.pdf');
  assert.deepEqual(downloads, [{
    account_id: 'attachment-account', folder: 'INBOX', uid: 3, uid_validity: 11,
    part: [2], destination: 'C:/Fixture/Catalogo.pdf',
  }]);
  assert.equal(component.savingAttachment, null);
  assert.equal(component.notice, 'Attachment saved.');
});

test('out-of-order reader responses cannot update the wrong message or mark it read', async () => {
  const older = deferred(), newer = deferred();
  const changes = [];
  const { component } = mailComponent({
    mailReadMessage: (_account, folder) => folder === 'INBOX' ? older.promise : newer.promise,
    mailSetSeen: async (_account, folder) => { changes.push(folder); },
    mailSyncNow: async () => {},
  });
  component.accounts = [{ id: 'reader-account', updated_at: 'revision' }];
  component.selectedId = 'reader-account';
  const oldRead = component.read(row('INBOX'));
  component.closeMessage();
  const newRead = component.read(row('Archive'));
  older.resolve(detail(row('INBOX')));
  await oldRead;
  assert.equal(component.messageLoading, true);
  assert.equal(component.message.header.folder, 'Archive');
  assert.deepEqual(changes, []);
  newer.resolve(detail(row('Archive')));
  await newRead;
  assert.equal(component.messageLoading, false);
  assert.equal(component.message.body, 'Archive');
  assert.deepEqual(changes, ['Archive']);
});

test('fast folder changes coalesce and a failed refresh leaves the last list visible', async () => {
  const first = deferred(), final = deferred();
  const calls = [];
  const { component } = mailComponent({
    mailListMessages: (_account, folder) => {
      calls.push(folder);
      return folder === 'INBOX' ? first.promise : final.promise;
    },
    mailOverview: async () => { throw 'mail_imap_connection'; },
  });
  component.selectedId = 'listing-account';
  const running = component.openFolder('INBOX');
  await component.openFolder('Trash');
  await component.openFolder('Sent');
  assert.deepEqual(calls, ['INBOX']);
  first.resolve(listing('INBOX'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['INBOX', 'Sent']);
  assert.equal(component.listing, null);
  final.resolve(listing('Sent'));
  await running;
  assert.equal(component.listing.folder, 'Sent');
  await component.autoRefresh();
  assert.equal(component.listing.folder, 'Sent');
  assert.equal(component.syncing, false);
  assert.match(component.listError, /Could not connect to IMAP/);
});

test('HTML is the default view and replies use the separate text representation', async () => {
  const header = { ...row('INBOX'), from: 'Ada <ada@example.test>', seen: true };
  const reply = { ...detail(header), body: 'Testo di Ada', html: '<b>Testo di Ada</b>' };
  const { component } = mailComponent({ mailReadMessage: async () => reply });
  component.accounts = [{ id: 'html-account', updated_at: 'revision' }];
  component.selectedId = 'html-account';
  component.messageMode = 'text';
  await component.read(header);
  assert.equal(component.messageMode, 'html');
  assert.equal(component.message.html, reply.html);
  await component.reply();
  assert.match(component.composer.body, /> Testo di Ada/);
  assert.doesNotMatch(component.composer.body, /<b>/);
});

test('a reply uses Reply-To, retains the conversation, and quotes the complete displayed message', async () => {
  const header = { ...row('INBOX'), from: 'Ada <ada@example.test>', subject: 'Catalogo', seen: true };
  const body = Array.from({ length: 230 }, (_, index) => `Riga ${index} ${'x'.repeat(50)}`).join('\n');
  const original = {
    ...detail(header), body, reply_to: ['team@example.test'],
    message_id: '<msg@example.test>', references: ['<first@example.test>', '<msg@example.test>'],
  };
  const { component } = mailComponent({ mailReadMessage: async () => original });
  component.accounts = [{ id: 'reply-account', updated_at: 'revision' }];
  component.selectedId = 'reply-account';
  await component.read(header);
  await component.reply();
  assert.equal(component.composer.to, 'team@example.test');
  assert.equal(component.composer.subject, 'Re: Catalogo');
  assert.equal(component.composer.inReplyTo, '<msg@example.test>');
  assert.deepEqual(component.composer.references, ['<first@example.test>', '<msg@example.test>']);
  assert.match(component.composer.body, /> Riga 229/);
  assert.ok(component.composer.body.length > 5000);
});

test('replying from Sent addresses the original recipient', async () => {
  const header = { ...row('Sent'), from: 'Studio <studio@example.test>', subject: 'Messaggio', seen: true };
  const original = { ...detail(header), reply_to: ['studio@example.test'], to_addresses: ['ada@example.test'] };
  const { component } = mailComponent({ mailReadMessage: async () => original });
  component.accounts = [{ id: 'sent-account', updated_at: 'revision' }];
  component.selectedId = 'sent-account';
  component.selectedFolder = 'Sent';
  component.folders = [{ name: 'Sent', role: 'sent', display: 'Sent', unread: 0 }];
  await component.read(header);
  await component.reply();
  assert.equal(component.composer.to, 'ada@example.test');
});

test('a reply confirmation cannot switch to a different message', async () => {
  const answer = deferred();
  const first = { ...detail(row('INBOX')), reply_to: ['first@example.test'] };
  const { component } = mailComponent({}, () => answer.promise);
  component.accounts = [{ id: 'reply-guard-account', updated_at: 'revision' }];
  component.selectedId = 'reply-guard-account';
  component.message = first;
  component.composeOpen = true;
  component.composer.body = 'Unsaved text';
  const action = component.reply();
  component.message = { ...detail(row('INBOX')), reply_to: ['second@example.test'] };
  answer.resolve(true);
  await action;
  assert.equal(component.composer.body, 'Unsaved text');
  assert.equal(component.composeOpen, true);
});

test('forwarding keeps the original text and attachments through draft save and reopen', async () => {
  const header = { ...row('INBOX'), from: 'Ada <ada@example.test>', subject: 'Catalogo', seen: true };
  const attachments = [{ part: [2], name: 'catalogo.pdf' }, { part: [3], name: 'foto.png' }];
  const original = { ...detail(header), body: 'Testo integrale\nseconda riga', attachments, attachment_count: 2 };
  let saved;
  const { component } = mailComponent({
    mailReadMessage: async () => original,
    mailSaveDraft: async input => {
      saved = { ...input, id: 'forward-draft', revision: 1, updated_at: 'now', delivery_uncertain: false };
      return saved;
    },
  });
  component.accounts = [{ id: 'forward-account', updated_at: 'revision' }];
  component.selectedId = 'forward-account';
  await component.read(header);
  await component.reply(true);
  assert.match(component.composer.body, /Testo integrale\nseconda riga/);
  assert.equal(component.composer.forwardedAttachments.length, 2);
  assert.equal(component.composer.forwardedAttachments[0].uid, header.uid);
  component.removeForwardedAttachment(1);
  await component.saveDraft();
  assert.equal(saved.forwarded_attachments.length, 1);
  assert.deepEqual(saved.forwarded_attachments[0].part, [2]);
  component.composeOpen = false;
  await component.openDraft(saved);
  assert.equal(component.composer.forwardedAttachments[0].name, 'catalogo.pdf');
  assert.match(component.composer.body, /seconda riga/);
});

test('an auction email prepared while mail is busy opens after that operation', async () => {
  const drafts = deferred();
  const { component } = mailComponent({ mailListDrafts: () => drafts.promise });
  component.accountsLoading = false;
  component.accounts = [{ id: 'prefill-account', updated_at: 'revision' }];
  component.selectedId = 'prefill-account';
  const loading = component.loadDrafts();
  component.prefill = { to: 'winner@example.test', subject: 'Auction', body: 'Prepared text' };
  let consumed = 0;
  component.prefillUsed.emit = () => { consumed++; component.prefill = null; };
  component.ngOnChanges({ prefill: {} });
  assert.equal(consumed, 0);
  drafts.resolve([]);
  await loading;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(consumed, 1);
  assert.equal(component.composer.body, 'Prepared text');
});

test('SMTP acceptance closes the editor before filing the copy, and refusal preserves the text', async () => {
  const account = { id: 'send-account', updated_at: 'revision' };
  const requests = [];
  const sent = deferred();
  let draft;
  const { component, emit } = mailComponent({
    mailListAccounts: async () => [account],
    mailListDrafts: async () => draft ? [draft] : [],
    mailSyncNow: async () => {},
    mailOverview: async () => ({ listing: listing('INBOX'), folders: [] }),
    mailSaveDraft: async input => {
      draft = { ...input, id: input.id || 'send-draft', revision: (input.revision ?? 0) + 1, delivery_uncertain: false };
      return draft;
    },
    mailSend: input => {
      requests.push(input);
      assert.equal(input.draft_id, draft.id);
      assert.equal(input.draft_revision, draft.revision);
      return requests.length === 1 ? sent.promise : Promise.reject('mail_smtp_auth:535');
    },
  });
  try {
    await component.ngOnInit();
    await component.startCompose();
    component.composer.body = 'Studio message';
    const sending = component.send();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(component.sending, true);
    assert.equal(draft.body, 'Studio message');
    sent.resolve({ delivery: 'accepted', sent_copy: 'pending', draft_cleanup_failed: false });
    await sending;
    assert.equal(component.composeOpen, false);
    assert.match(component.deliveryNotice, /Saving a copy in Sent/);
    emit('mail-sent-copy', { request_id: 'another-send', status: 'saved' });
    assert.match(component.deliveryNotice, /Saving a copy in Sent/);
    emit('mail-sent-copy', { request_id: requests[0].request_id, status: 'not_saved' });
    assert.match(component.deliveryNotice, /Unable to confirm the copy in Sent/);
    assert.equal(requests.length, 1);
    await component.startCompose();
    component.composer.body = 'Text to keep';
    await component.send();
    assert.equal(component.composer.body, 'Text to keep');
    assert.equal(component.composeOpen, true);
    assert.equal(component.composer.id, draft.id);
    assert.match(component.sendError, /SMTP login rejected.+535/);
  } finally {
    component.ngOnDestroy();
  }
});

test('an uncertain send restores the saved draft and requires verification before retrying', async () => {
  const account = { id: 'recover-account', updated_at: 'revision' };
  const submissions = [], prompts = [];
  const approvals = [true, false, true];
  let draft;
  const { component } = mailComponent({
    mailListDrafts: async () => draft ? [draft] : [],
    mailSaveDraft: async input => {
      draft = {
        ...input, id: input.id || 'recover-draft', revision: (input.revision ?? 0) + 1,
        delivery_uncertain: draft?.delivery_uncertain ?? false,
      };
      return draft;
    },
    mailSend: async input => {
      submissions.push(input);
      assert.equal(draft.body, 'Original text on disk');
      if (submissions.length === 1) {
        draft = { ...draft, revision: draft.revision + 1, delivery_uncertain: true };
        throw 'mail_smtp_uncertain';
      }
      draft = undefined;
      return { delivery: 'accepted', sent_copy: 'not_configured', draft_cleanup_failed: false };
    },
  }, async message => { prompts.push(message); return approvals.shift(); });
  component.accounts = [account];
  component.selectedId = account.id;
  await component.startCompose();
  component.composer.body = 'Original text on disk';
  await component.send();
  assert.equal(component.composeOpen, true);
  assert.equal(component.composer.id, draft.id);
  assert.equal(component.composer.deliveryUncertain, true);
  assert.match(component.sendError, /did not confirm the send/);
  await component.send();
  assert.match(prompts[1], /previous delivery/);
  assert.equal(submissions.length, 1);
  await component.send();
  assert.equal(submissions[1].confirm_uncertain, true);
  assert.equal(component.composeOpen, false);
  assert.deepEqual(component.drafts, []);
});
