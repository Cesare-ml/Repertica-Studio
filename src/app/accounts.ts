import { invoke } from '@tauri-apps/api/core';

export interface AccountSummary { id: string; name: string; has_pin: boolean; active: boolean; primary: boolean }
export interface AccountOverview {
  locked: boolean;
  language: string | null;
  problem: 'registry_unreadable' | 'account_unavailable' | null;
  accounts: AccountSummary[];
}

export const accountsApi = {
  overview: () => invoke<AccountOverview>('account_overview'),
  unlock: (pin: string) => invoke<void>('account_unlock', { pin }),
  recover: (code: string) => invoke<void>('account_recover', { code }),
  switchTo: (id: string) => invoke<void>('account_switch', { id }),
  lock: () => invoke<void>('account_lock'),
  add: (name: string) => invoke<void>('account_add', { name }),
  rename: (name: string) => invoke<void>('account_rename', { name }),
  setPin: (pin: string, current: string | null) => invoke<string>('account_set_pin', { pin, current }),
  removePin: (current: string) => invoke<void>('account_remove_pin', { current }),
  remove: (id: string, pin: string | null) => invoke<string>('account_remove', { id, pin }),
};

export const validPin = (pin: string): boolean => /^\d{4,8}$/.test(pin);

/** The native side answers with stable codes; anything else is already a readable message. */
export function accountErrorText(error: unknown, tr: (key: string) => string, secret: 'pin' | 'code' = 'pin'): string {
  const code = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  const wait = /^pin_wait:(\d+)$/.exec(code);
  if (wait) return `${tr('Troppi tentativi. Secondi di attesa prima di riprovare:')} ${wait[1]}`;
  switch (code) {
    case 'pin_wrong': return secret === 'code' ? tr('Codice di recupero non corretto.') : tr('PIN non corretto.');
    case 'pin_invalid': return tr('Il PIN deve avere da 4 a 8 cifre.');
    case 'account_name_taken': return tr('Esiste già un account con questo nome.');
    case 'account_name_invalid': return tr('Scrivi un nome di massimo 80 caratteri.');
    case 'registry_unreadable': return tr('Il file degli account è danneggiato. Nessun archivio è stato modificato: contatta l’assistenza.');
    default: return code && !/^[a-z_]+$/.test(code) ? code : tr('Operazione sull’account non riuscita.');
  }
}
