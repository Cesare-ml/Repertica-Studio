import test from 'node:test';
import assert from 'node:assert/strict';
import { allMcpPermissions, enablesDirectWrites, readOnlyMcpPermissions } from '../src/app/mcp-permissions.ts';
import { translate } from '../src/app/i18n.ts';
import { readFileSync } from 'node:fs';

test('allow everything enables each category with review, and reset returns to read-only', () => {
  const all = allMcpPermissions();
  assert.equal(all.mode, 'review');
  for (const [key, value] of Object.entries(all)) if (key !== 'mode') assert.equal(value, true, key);
  const off = readOnlyMcpPermissions();
  assert.equal(off.mode, 'read_only');
  for (const [key, value] of Object.entries(off)) if (key !== 'mode') assert.equal(value, false, key);
});

test('enabling additional direct editing categories requires confirmation', () => {
  const current = { ...readOnlyMcpPermissions(), mode: 'direct', allow_artworks: true };
  assert.equal(enablesDirectWrites({ ...current }, current), false);
  assert.equal(enablesDirectWrites({ ...current, allow_collectors: true }, current), true);
  // Analysis has its own automatic permission, independent of the global write mode.
  assert.equal(enablesDirectWrites({ ...current, allow_analysis_save: true }, current), false);
  assert.equal(enablesDirectWrites({ ...current, allow_mail_send: true }, current), false);
  assert.equal(enablesDirectWrites({ ...current, mode: 'review', allow_collectors: true }, current), false);
});

test('new mailbox permissions and approval prompts are translated', () => {
  for (const key of ['Consenti tutto', 'Opere', 'Collezionisti', 'Posta', 'Vendite', 'Certificati', 'Salvare automaticamente le analisi delle opere', 'Richiede le foto. Puoi rileggere i risultati nell’assistente IA.', 'Salvataggio analisi', 'Leggere la posta', 'Inviare email', 'Invio in corso o da verificare']) {
    for (const lang of ['en', 'es', 'fr', 'de']) assert.notEqual(translate(key, lang), key, `${lang}: ${key}`);
  }
});

test('permission options are grouped by their section, including both mailbox operations', () => {
  const template = readFileSync(new URL('../src/app/app.component.html', import.meta.url), 'utf8');
  const groups = [...template.matchAll(/<fieldset class="mcp-permission-group">([\s\S]*?)<\/fieldset>/g)].map(match => match[1]);
  const groupOf = permission => groups.findIndex(group => group.includes(`mcpPermissionsDraft.${permission}`));
  assert.equal(groups.length, 5);
  for (const key of ['allow_photos', 'allow_artworks', 'allow_analysis_save', 'allow_collectors', 'allow_contacts', 'allow_mail_read', 'allow_mail_send', 'allow_sales', 'allow_certificates']) assert.ok(groupOf(key) >= 0, key);
  assert.equal(groupOf('allow_photos'), groupOf('allow_artworks'));
  assert.equal(groupOf('allow_photos'), groupOf('allow_analysis_save'));
  assert.equal(groupOf('allow_collectors'), groupOf('allow_contacts'));
  assert.equal(groupOf('allow_mail_read'), groupOf('allow_mail_send'));
  assert.equal(new Set(['allow_artworks', 'allow_collectors', 'allow_mail_read', 'allow_sales', 'allow_certificates'].map(groupOf)).size, 5);
});
