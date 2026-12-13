import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, OnInit, ViewEncapsulation } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { accountErrorText, AccountOverview, AccountSummary, accountsApi, validPin } from './accounts';
import { AppLanguage, chooseLanguage, translate } from './i18n';

/** Shown instead of the whole application while the chosen account has not been opened with its PIN. */
@Component({
  selector: 'rp-root',
  standalone: true,
  imports: [CommonModule, FormsModule],
  encapsulation: ViewEncapsulation.None,
  styles: [`
    .lock{min-height:100vh;display:grid;place-items:center;padding:24px}
    .lock-card{width:100%;max-width:400px;display:grid;justify-items:center;gap:14px;text-align:center}
    .lock-card h1{margin:0;font-family:Georgia,'Times New Roman',serif;font-weight:500;font-size:30px}
    .lock-card p{margin:0;font-size:13px;color:#536b5b}
    .lock-card form{width:100%;display:grid;gap:10px}
    .lock-card label{display:grid;gap:6px;text-align:left;font-size:12px;font-weight:600;color:#4d5f56}
    .lock-card input{width:100%;padding:12px;border:1px solid #d9ddd5;border-radius:10px;background:#fff;font-size:18px;letter-spacing:3px;text-align:center}
    .lock-card button{border:1px solid #dddcd6;background:#fff;color:#4a5751;border-radius:9px;padding:11px 18px;font-weight:600;font-size:12px}
    .lock-card button.primary{background:#285343;border-color:#285343;color:#fff;font-weight:700}
    .lock-card button.link{border:0;background:none;color:#315e4c;padding:4px}
    .lock-error{color:#8a463b!important}
    .lock-others{width:100%;display:grid;gap:8px;border-top:1px solid #e2e0d8;padding-top:16px}
  `],
  template: `
    <main class="lock" *ngIf="overview">
      <div class="lock-card">
        <img src="assets/icons/repertica-mark.svg" width="56" height="56" alt="">
        <h1>{{ active?.name || tr('Il mio studio') }}</h1>

        <p class="lock-error" role="alert" *ngIf="overview.problem === 'registry_unreadable'">{{ tr('Il file degli account è danneggiato. Nessun archivio è stato modificato: contatta l’assistenza.') }}</p>
        <p class="lock-error" role="alert" *ngIf="overview.problem === 'account_unavailable'">{{ tr('Non è stato possibile aprire l’account scelto: è selezionato il primo account. Nessun file è stato modificato.') }}</p>

        <ng-container *ngIf="overview.problem !== 'registry_unreadable' && !recovered">
          <form (ngSubmit)="unlock()" *ngIf="!forgotten">
            <label><span>{{ tr('Inserisci il PIN') }}</span>
              <input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="8" [(ngModel)]="pin" autofocus></label>
            <button type="submit" class="primary" [disabled]="busy || !validPin(pin)">{{ tr('Sblocca') }}</button>
          </form>
          <form (ngSubmit)="recover()" *ngIf="forgotten">
            <label><span>{{ tr('Codice di recupero') }}</span>
              <input name="code" type="text" autocomplete="off" spellcheck="false" maxlength="20" [(ngModel)]="code" autofocus></label>
            <button type="submit" class="primary" [disabled]="busy || !code.trim()">{{ tr('Recupera l’accesso') }}</button>
          </form>
          <button type="button" class="link" (click)="forgotten = !forgotten; error = ''">{{ forgotten ? tr('Torna al PIN') : tr('PIN dimenticato?') }}</button>
        </ng-container>

        <ng-container *ngIf="recovered">
          <p role="status">{{ tr('PIN rimosso. Puoi impostarne uno nuovo dal pulsante dell’account.') }}</p>
          <button type="button" class="primary" (click)="enter()">{{ tr('Continua') }}</button>
        </ng-container>

        <p class="lock-error" role="alert" *ngIf="error">{{ error }}</p>

        <div class="lock-others" *ngIf="others.length && !recovered">
          <p>{{ tr('Apri un altro account') }}</p>
          <button type="button" *ngFor="let account of others" (click)="switchTo(account)" [disabled]="busy">{{ account.name || tr('Il mio studio') }}</button>
        </div>
      </div>
    </main>
  `,
})
export class LockScreenComponent implements OnInit {
  overview: AccountOverview | null = null;
  language: AppLanguage = 'en';
  pin = '';
  code = '';
  forgotten = false;
  recovered = false;
  busy = false;
  error = '';
  readonly validPin = validPin;

  constructor(private readonly change: ChangeDetectorRef) {}

  get active(): AccountSummary | undefined { return this.overview?.accounts.find(a => a.active); }
  get others(): AccountSummary[] {
    return this.overview?.problem === 'registry_unreadable' ? [] : this.overview?.accounts.filter(a => !a.active) ?? [];
  }
  tr(key: string): string { return translate(key, this.language); }

  async ngOnInit(): Promise<void> {
    this.overview = await accountsApi.overview();
    this.language = chooseLanguage(this.overview.language ?? navigator.language);
    document.documentElement.lang = this.language;
    this.change.detectChanges();
  }

  async unlock(): Promise<void> {
    if (this.busy || !validPin(this.pin)) return;
    await this.run(async () => { await accountsApi.unlock(this.pin); this.enter(); });
    this.pin = '';
    this.change.detectChanges();
  }

  async recover(): Promise<void> {
    if (this.busy || !this.code.trim()) return;
    await this.run(async () => { await accountsApi.recover(this.code); this.recovered = true; }, 'code');
  }

  async switchTo(account: AccountSummary): Promise<void> {
    await this.run(() => accountsApi.switchTo(account.id));
  }

  /** The interface is built again from the start, now that the account is open. */
  enter(): void { window.location.reload(); }

  private async run(action: () => Promise<void>, secret: 'pin' | 'code' = 'pin'): Promise<void> {
    this.busy = true;
    this.error = '';
    this.change.detectChanges();
    try { await action(); }
    catch (error) { this.error = accountErrorText(error, key => this.tr(key), secret); }
    finally { this.busy = false; this.change.detectChanges(); }
  }
}
