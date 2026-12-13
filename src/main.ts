import { bootstrapApplication } from '@angular/platform-browser';
import { isTauri } from '@tauri-apps/api/core';
import { AppComponent } from './app/app.component';
import { setAccountScope } from './app/account-scope';
import { accountsApi } from './app/accounts';
import { LockScreenComponent } from './app/lock-screen.component';

async function start(): Promise<void> {
  // Which account is open decides where preferences are read from, so ask before building the interface.
  const overview = isTauri() ? await accountsApi.overview().catch(() => null) : null;
  setAccountScope(overview?.accounts.find(account => account.active)?.id);
  await bootstrapApplication(overview?.locked ? LockScreenComponent : AppComponent);
}
start().catch(error => console.error('Repertica boot failed', error));
