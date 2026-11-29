import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { csvRegisterOptions } from '../src/app/csv-registers.ts';
import { translate } from '../src/app/i18n.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const kinds = ['artworks', 'gallery', 'collectors', 'collector_photos', 'raw_files', 'certificates', 'sales', 'balances', 'receipts', 'expenses', 'expense_monthly_categories', 'allocations', 'allocation_parts', 'installments', 'media_items', 'media_revisions', 'media_tags', 'media_collections'];

test('all eighteen backend CSV register kinds have unique local export labels and filenames', () => {
  assert.deepEqual(Object.keys(csvRegisterOptions).sort(), [...kinds].sort());
  const backend = read('src-tauri/src/export.rs');
  const filenames = new Set();
  for (const kind of kinds) {
    const option = csvRegisterOptions[kind];
    assert.match(backend, new RegExp('"' + kind + '"\\s*=>'));
    assert.ok(option.title && option.filename && option.success);
    assert.match(option.filename, /^[a-z]+$/);
    assert.ok(!filenames.has(option.filename));
    filenames.add(option.filename);
    assert.notEqual(translate(option.title, 'en'), option.title);
    assert.notEqual(translate(option.success, 'en'), option.success);
  }
});

test('every archive register export has an accessible button and uses native save IPC', () => {
  const html = read('src/app/app.component.html');
  const component = read('src/app/app.component.ts');
  const api = read('src/app/api.ts');
  for (const kind of kinds) {
    assert.ok(html.includes("exportLedger('" + kind + "')"));
    assert.ok(api.includes("'export_ledger_csv'"));
  }
  assert.match(component, /save\(\{/);
  assert.match(component, /csvRegisterOptions\[kind\]/);
  assert.match(component, /api\.exportLedgerCsv\(kind, destination\)/);
});

test('sale receipt CSV is a separate on-demand register, never mislabeled as sale revenue', () => {
  const backend = read('src-tauri/src/export.rs');
  const html = read('src/app/app.component.html');
  assert.match(backend, /"receipt_id;sale_id;received_at;artwork_id;/);
  assert.match(backend, /FROM sale_receipts r JOIN sales s ON s.id=r.sale_id/);
  assert.match(html, /exportLedger\('receipts'\)/);
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate('Esporta incassi CSV', locale), 'Esporta incassi CSV');
    assert.notEqual(translate('Registro incassi esportato in CSV locale.', locale), 'Registro incassi esportato in CSV locale.');
  }
});

test('receipt export includes optional one-to-one evidence metadata without binary files', () => {
  const backend = read('src-tauri/src/export.rs');
  const documentation = read('docs/DATA-PORTABILITY.md');
  assert.match(backend, /LEFT JOIN sale_receipt_attachments evidence ON evidence\.receipt_id=r\.id/);
  assert.match(backend, /attachment_path;attachment_original_name;attachment_mime;attachment_size_bytes;attachment_sha256;attachment_created_at/);
  assert.match(backend, /evidence\.media_path,evidence\.original_name,evidence\.mime_type/);
  assert.match(documentation, /non il CSV/);
});

test('sale balances export includes exact cents and does not infer receipt records', () => {
  const backend = read('src-tauri/src/export.rs');
  const html = read('src/app/app.component.html');
  assert.match(backend, /"sale_id;sold_at;artwork_id;artwork_code;artwork_title;collector_id;collector_name;currency;gross_cents;received_cents;outstanding_cents;created_at"/);
  assert.match(backend, /FROM sale_receipts GROUP BY sale_id/);
  assert.match(html, /exportLedger\('balances'\)/);
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate('Esporta saldi vendite CSV', locale), 'Esporta saldi vendite CSV');
    assert.notEqual(translate('Saldi vendite esportati in CSV locale.', locale), 'Saldi vendite esportati in CSV locale.');
  }
});

test('artwork register appends purchaser UUIDs and keeps the unsold works via LEFT JOIN', () => {
  const backend = read('src-tauri/src/export.rs');
  assert.match(backend, /fixed_price_cents;sale_id;collector_id;collector_name;sold_at;image_media_id"/);
  assert.match(backend, /FROM artworks a\s+LEFT JOIN sales s ON s\.artwork_id=a\.id\s+LEFT JOIN collectors c ON c\.id=s\.collector_id/);
  assert.match(backend, /s\.id,s\.collector_id,c\.name,s\.sold_at,a\.image_media_id/);
  assert.equal(csvRegisterOptions.artworks.title, 'Esporta opere CSV (con acquirenti)');
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate(csvRegisterOptions.artworks.title, locale), csvRegisterOptions.artworks.title);
  }
});

test('gallery metadata export preserves image UUIDs, artwork relation, captions and order', () => {
  const backend = read('src-tauri/src/export.rs');
  const html = read('src/app/app.component.html');
  assert.match(backend, /"image_id;artwork_id;artwork_code;artwork_title;image_path;caption;sort_order;created_at;kind;media_id"/);
  assert.match(backend, /i\.caption,i\.sort_order,i\.created_at,i\.kind,i\.media_id/);
  assert.match(backend, /FROM artwork_images i JOIN artworks a ON a.id=i.artwork_id/);
  assert.match(backend, /ORDER BY a.code COLLATE NOCASE,a.id,i.sort_order,i.created_at,i.id/);
  assert.match(html, /exportLedger\('gallery'\)/);
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate('Esporta metadati galleria CSV', locale), 'Esporta metadati galleria CSV');
    assert.notEqual(translate('Metadati galleria esportati in CSV locale.', locale),
      'Metadati galleria esportati in CSV locale.');
  }
});


test('collector photos and RAW metadata CSV exports are accessible and translated in all languages', () => {
  const html = read('src/app/app.component.html');
  const backend = read('src-tauri/src/export.rs');
  for (const kind of ['collector_photos', 'raw_files']) {
    const option = csvRegisterOptions[kind];
    assert.match(backend, new RegExp('"' + kind + '"\\s*=>'));
    assert.ok(html.includes("exportLedger('" + kind + "')"));
    for (const locale of ['en', 'es', 'fr', 'de']) {
      assert.notEqual(translate(option.title, locale), option.title);
      assert.notEqual(translate(option.success, locale), option.success);
    }
  }
  assert.match(backend, /FROM collector_images p JOIN collectors c ON c.id=p.collector_id/);
  assert.match(backend, /FROM artwork_raw_files r JOIN artworks a ON a.id=r.artwork_id/);
});

test('media metadata exports include full catalog and revision history with translated labels', () => {
  const backend = read('src-tauri/src/export.rs');
  const html = read('src/app/app.component.html');
  for (const kind of ['media_items', 'media_revisions', 'media_tags', 'media_collections']) {
    assert.ok(html.includes("exportLedger('" + kind + "')"));
    for (const locale of ['en', 'es', 'fr', 'de']) {
      assert.notEqual(translate(csvRegisterOptions[kind].title, locale), csvRegisterOptions[kind].title);
      assert.notEqual(translate(csvRegisterOptions[kind].success, locale), csvRegisterOptions[kind].success);
    }
  }
  assert.match(backend, /FROM media_items ORDER BY created_at,id/);
  assert.match(backend, /FROM media_revisions ORDER BY media_id,number,id/);
  assert.match(backend, /r\.id=m\.current_revision_id AND r\.media_id=m\.id/);
});

test('media organization exports preserve empty groups and stable membership IDs', () => {
  const backend = read('src-tauri/src/export.rs');
  assert.match(backend, /"tag_id;tag_name;media_id"/);
  assert.match(backend, /FROM media_tags t LEFT JOIN media_item_tags l ON l.tag_id=t.id/);
  assert.match(backend, /"collection_id;collection_name;created_at;media_id"/);
  assert.match(backend, /FROM media_collections c LEFT JOIN media_collection_items l ON l.collection_id=c.id/);
});

test('current allocation settings export is separate from historic sale shares and preserves an empty disabled plan', () => {
  const backend = read('src-tauri/src/export.rs');
  assert.match(backend, /"allocation_enabled;part_id;part_name;configured_share_bp;pays_expenses;position;active"/);
  assert.match(backend, /FROM allocation_settings s LEFT JOIN allocation_parts p ON 1=1/);
  assert.match(backend, /crate::allocations::all_parts\(conn\)\?/);
  assert.match(backend, /crate::allocations::shares_for_new_sale\(conn\)\?/);
  const option = csvRegisterOptions.allocation_parts;
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate(option.title, locale), option.title);
    assert.notEqual(translate(option.success, locale), option.success);
  }
});

test('monthly registered expenses export groups exact category codes and all archive months', () => {
  const backend = read('src-tauri/src/export.rs');
  assert.match(backend, /"month;category;expense_count;registered_expense_cents"/);
  assert.match(backend, /FROM expenses GROUP BY substr\(expense_date,1,7\),category COLLATE BINARY/);
  assert.match(backend, /"expenses" \| "expense_monthly_categories" => \("expenses", "expense_date", "spesa"\)/);
  const option = csvRegisterOptions.expense_monthly_categories;
  for (const locale of ['en', 'es', 'fr', 'de']) {
    assert.notEqual(translate(option.title, locale), option.title);
    assert.notEqual(translate(option.success, locale), option.success);
  }
});
