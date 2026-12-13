/**
 * Interface preferences that belong to one artist (auction drafts, certificate layout...) are stored under that
 * account's own key. The first account keeps the plain keys it has always used, so nothing is lost on update.
 */
let suffix = '';

export function setAccountScope(accountId: string | null | undefined): void {
  suffix = accountId && accountId !== 'primary' ? `::${accountId}` : '';
}

export function accountKey(key: string): string { return key + suffix; }

export function accountStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!suffix) return localStorage;
    const storage = localStorage;
    return {
      getItem: key => storage.getItem(accountKey(key)),
      setItem: (key, value) => storage.setItem(accountKey(key), value),
    };
  } catch { return null; }
}
