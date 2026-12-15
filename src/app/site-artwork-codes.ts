import type { Artwork } from './models';

// Keep in step with the artist guide's kit/start.js. The first visible work is the cover.
const guideCode = /^[A-Z0-9]{1,12}([._-])(?:[1-9]\d{3}\1)?\d{2,19}$/;
const reserved = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])\./;

export async function copyWebsiteCodes(
  selection: readonly Pick<Artwork, 'code'>[],
  writeText: (text: string) => Promise<void>
): Promise<'codesCount' | 'codesInvalid' | 'codesCopied' | 'codesBlocked'> {
  if (!selection.length || selection.length > 24) return 'codesCount';
  const codes = selection.map(work => work.code?.trim().toUpperCase());
  if (new Set(codes).size !== codes.length || codes.some(code => !guideCode.test(code) || reserved.test(code))) {
    return 'codesInvalid';
  }
  try {
    await writeText(codes.join(', '));
    return 'codesCopied';
  } catch {
    return 'codesBlocked';
  }
}
