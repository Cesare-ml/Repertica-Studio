/** Default options for the technique and support menus. */
export const OTHER_CHOICE = 'Altro';

export const TECHNIQUES: readonly string[] = [
  'Olio', 'Acrilico', 'Tecnica mista', 'Tecnica mista e olio', 'Acquerello', 'Acquerello e matita',
  'Acquerello e inchiostri', 'Grafite', 'Carboncino', 'Pastello', 'Pennarello',
  'Modellazione', 'Intaglio', 'Fusione', 'Assemblaggio',
  'Mosaico', 'Stampa', 'Stampa digitale', 'Cianotipia', 'Serigrafia', 'Incisione',
  'Litografia', 'Linoleografia', 'Xilografia', 'Monotipo', 'Fotografia', 'Collage',
];

export const SUPPORTS: readonly string[] = [
  'Tela', 'Tela di lino', 'Carta', 'Carta Fabriano', 'Carta da acquerello', 'Tavola', 'Legno', 'Cartone telato', 'Pannello',
  'Argilla', 'Bronzo', 'Pietra', 'Gesso', 'Resina',
];

export interface MenuState {
  /** Value shown by the menu: '' (nothing chosen), one of the options, or `OTHER_CHOICE`. */
  choice: string;
  /** Free text, only meaningful when the choice is `OTHER_CHOICE`. */
  other: string;
}

/** Compare imported menu values without losing the original free-text entry.
 * Historical archives can use non-breaking spaces, compatibility-width Latin letters
 * or repeated whitespace, while the dropdown uses canonical option labels.
 */
function optionKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Reuse techniques and supports from the archive, including free-text entries. */
export function optionsByUsage(options: readonly string[], history: Iterable<string | null>): string[] {
  const entries = new Map(options.map(label => [optionKey(label), { label, count: 0 }]));
  const otherKey = optionKey(OTHER_CHOICE);
  for (const value of history) {
    const label = value?.trim() ?? '';
    const key = optionKey(label);
    if (!key || key === otherKey) continue;
    const entry = entries.get(key);
    if (entry) entry.count++;
    else entries.set(key, { label, count: 1 });
  }
  return [...entries.values()].sort((a, b) => b.count - a.count).map(entry => entry.label);
}

/** Work out what the menu should show for a stored value; values that are not in the list become "Altro". */
export function menuStateFor(options: readonly string[], value: string | null | undefined): MenuState {
  const text = (value ?? '').trim();
  if (!text) return { choice: '', other: '' };
  const known = options.find(option => optionKey(option) === optionKey(text));
  return known ? { choice: known, other: '' } : { choice: OTHER_CHOICE, other: text };
}

/** The value to store for the current menu state (null when nothing is chosen or "Altro" is still empty). */
export function valueFor(choice: string, other: string): string | null {
  if (choice === OTHER_CHOICE) return other.trim() || null;
  return choice.trim() || null;
}
