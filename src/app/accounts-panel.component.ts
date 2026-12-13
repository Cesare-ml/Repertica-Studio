import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, ViewEncapsulation } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { isTauri } from '@tauri-apps/api/core';
import { accountErrorText, AccountOverview, AccountSummary, accountsApi, validPin } from './accounts';
import { confirmed } from './confirm-dialog';
import { AppLanguage, translate } from './i18n';

/** The account button and its dialog: switch artist, add one, protect the one in use with a PIN. */
@Component({
  selector: 'rp-accounts',
  standalone: true,
  imports: [CommonModule, FormsModule],
  encapsulation: ViewEncapsulation.None,
  styles: [`
    .acc-open{display:flex;align-items:center;gap:8px;max-width:240px;border:1px solid #dddcd6;background:#fff;color:#33463f;border-radius:99px;padding:8px 14px;font-weight:700;font-size:12px}
    .acc-open span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .acc-shade{position:fixed;inset:0;z-index:120;background:#1e302bac;display:flex;justify-content:center;align-items:flex-start;padding:24px;overflow:auto;text-align:left}
    .acc-dialog{width:min(100%,560px);margin:auto;background:#fff;border-radius:18px;box-shadow:0 20px 70px #142c2866;padding:26px;display:grid;gap:18px}
    .acc-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
    .acc-head h2{margin:0;font-family:Georgia,'Times New Roman',serif;font-weight:500;font-size:24px}
    .acc-dialog p{margin:0;font-size:12px;color:#66746d;line-height:1.5}
    .acc-list{display:grid;gap:8px;margin:0;padding:0;list-style:none}
    .acc-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border:1px solid #e3e6e0;border-radius:11px;padding:10px 12px}
    .acc-row.active{border-color:#9fbbac;background:#f2f7f3}
    .acc-row strong{flex:1;min-width:120px;font-size:13px;overflow-wrap:anywhere}
    .acc-row small{font-size:11px;color:#6b7e70}
    .acc-box{display:grid;gap:10px;border-top:1px solid #eef0ec;padding-top:14px}
    .acc-box h3{margin:0;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#4d5f56}
    .acc-line{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end}
    .acc-line label{display:grid;gap:5px;flex:1;min-width:130px;font-size:12px;font-weight:600;color:#4d5f56}
    .acc-line input{width:100%;padding:9px 11px;border:1px solid #d9ddd5;border-radius:8px;background:#fff}
    .acc-dialog button{border:1px solid #dddcd6;background:#fff;color:#4a5751;border-radius:9px;padding:10px 14px;font-weight:600;font-size:12px}
    .acc-dialog button.primary{background:#285343;border-color:#285343;color:#fff}
    .acc-dialog button.danger{color:#a3382c}
    .acc-code{font:700 22px/1.4 ui-monospace,Consolas,monospace;letter-spacing:2px;text-align:center;user-select:all;background:#f3f4f0;border-radius:10px;padding:14px}
    .acc-note{padding:9px 12px;border-radius:9px;background:#e3f1e6;color:#2c6a3e!important}
    .acc-note.err{background:#fbe9e6;color:#a3382c!important}
  `],
  template: `
    <button type="button" class="acc-open" *ngIf="overview && (!onlyWhenSeveral || overview.accounts.length > 1)" (click)="show()" [attr.aria-label]="tr('Account artisti') + ': ' + label(active)">
      <span>{{ overview.accounts.length > 1 ? label(active) : tr('Account') }}</span><span aria-hidden="true">▾</span>
    </button>

    <div class="acc-shade" *ngIf="open && overview" (keydown.escape)="close()">
      <section class="acc-dialog" role="dialog" aria-modal="true" aria-labelledby="acc-title">
        <div class="acc-head"><h2 id="acc-title">{{ tr('Account artisti') }}</h2>
          <button type="button" (click)="close()" [disabled]="working || !!recoveryCode">{{ tr('Chiudi') }}</button></div>

        <ng-container *ngIf="recoveryCode">
          <p>{{ tr('Annota questo codice di recupero e conservalo: serve se dimentichi il PIN. Non verrà mostrato di nuovo.') }}</p>
          <div class="acc-code">{{ recoveryCode }}</div>
          <button type="button" class="primary" (click)="recoveryCode = ''">{{ tr('Ho annotato il codice') }}</button>
        </ng-container>

        <ng-container *ngIf="!recoveryCode">
          <p>{{ tr('Ogni account ha il proprio archivio: opere, collezionisti, vendite, posta, accesso online e backup.') }}</p>
          <p class="acc-note" role="status" *ngIf="notice">{{ notice }}</p>
          <p class="acc-note err" role="alert" *ngIf="error">{{ error }}</p>

          <ul class="acc-list">
            <li class="acc-row" *ngFor="let account of overview.accounts" [class.active]="account.active">
              <strong>{{ label(account) }}</strong>
              <small *ngIf="account.has_pin">{{ tr('Protetto da PIN') }}</small>
              <small *ngIf="account.active">{{ tr('In uso') }}</small>
              <button type="button" class="primary" *ngIf="!account.active" (click)="switchTo(account)" [disabled]="working || disabled">{{ tr('Apri') }}</button>
              <button type="button" class="danger" *ngIf="!account.active && !account.primary" (click)="askRemove(account)" [disabled]="working || disabled">{{ tr('Rimuovi') }}</button>
              <form class="acc-line" style="width:100%" *ngIf="removing === account.id" (ngSubmit)="remove(account)">
                <label><span>{{ tr('PIN dell’account da rimuovere') }}</span>
                  <input name="removePin" type="password" inputmode="numeric" autocomplete="off" maxlength="8" [(ngModel)]="removePin"></label>
                <button type="submit" class="danger" [disabled]="working || !validPin(removePin)">{{ tr('Conferma') }}</button>
              </form>
            </li>
          </ul>

          <form class="acc-box" (ngSubmit)="add()">
            <h3>{{ tr('Aggiungi un artista') }}</h3>
            <div class="acc-line">
              <label><span>{{ tr('Nome dell’artista') }}</span><input name="newName" maxlength="80" [(ngModel)]="newName"></label>
              <button type="submit" class="primary" [disabled]="working || disabled || !newName.trim()">{{ tr('Crea e apri') }}</button>
            </div>
          </form>

          <form class="acc-box" (ngSubmit)="rename()">
            <h3>{{ tr('Account in uso') }}</h3>
            <div class="acc-line">
              <label><span>{{ tr('Nome dell’account') }}</span><input name="name" maxlength="80" [(ngModel)]="name"></label>
              <button type="submit" [disabled]="working || !name.trim() || name.trim() === active?.name">{{ tr('Salva nome') }}</button>
            </div>
          </form>

          <form class="acc-box" (ngSubmit)="savePin()">
            <h3>{{ tr('PIN di accesso') }}</h3>
            <p>{{ tr('Il PIN protegge l’apertura dell’account in Repertica Studio e chiude l’accesso agli assistenti AI. Non cifra i file salvati su questo computer.') }}</p>
            <div class="acc-line">
              <label *ngIf="active?.has_pin"><span>{{ tr('PIN attuale') }}</span>
                <input name="current" type="password" inputmode="numeric" autocomplete="off" maxlength="8" [(ngModel)]="currentPin"></label>
              <label><span>{{ tr('Nuovo PIN (da 4 a 8 cifre)') }}</span>
                <input name="pin" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" [(ngModel)]="pin"></label>
              <label><span>{{ tr('Ripeti il PIN') }}</span>
                <input name="repeat" type="password" inputmode="numeric" autocomplete="new-password" maxlength="8" [(ngModel)]="repeat"></label>
            </div>
            <div class="acc-line">
              <button type="submit" class="primary" [disabled]="working || !validPin(pin) || !repeat || (active?.has_pin && !validPin(currentPin))">{{ active?.has_pin ? tr('Cambia PIN') : tr('Imposta PIN') }}</button>
              <button type="button" *ngIf="active?.has_pin" (click)="removeOwnPin()" [disabled]="working || !validPin(currentPin)">{{ tr('Togli PIN') }}</button>
              <button type="button" *ngIf="active?.has_pin" (click)="lock()" [disabled]="working || disabled">{{ tr('Blocca ora') }}</button>
            </div>
          </form>
        </ng-container>
      </section>
    </div>
  `,
})
export class AccountsPanelComponent implements OnInit {
  @Input() language: AppLanguage = 'en';
  /** True while the application is busy with something a restart would interrupt. */
  @Input() disabled = false;
  @Input() onlyWhenSeveral = false;
  @Output() readonly problem = new EventEmitter<string>();

  overview: AccountOverview | null = null;
  open = false;
  working = false;
  error = '';
  notice = '';
  name = '';
  newName = '';
  pin = '';
  repeat = '';
  currentPin = '';
  removing = '';
  removePin = '';
  recoveryCode = '';
  readonly validPin = validPin;

  constructor(private readonly change: ChangeDetectorRef) {}

  get active(): AccountSummary | undefined { return this.overview?.accounts.find(a => a.active); }
  tr(key: string): string { return translate(key, this.language); }
  label(account: AccountSummary | undefined): string { return account?.name || this.tr('Il mio studio'); }

  async ngOnInit(): Promise<void> {
    if (!isTauri()) return;
    await this.reload();
    if (this.overview?.problem === 'account_unavailable') {
      this.problem.emit(this.tr('Non è stato possibile aprire l’account scelto: è selezionato il primo account. Nessun file è stato modificato.'));
    }
  }

  async show(): Promise<void> {
    this.clearFields();
    this.error = this.notice = '';
    await this.reload();
    this.name = this.active?.name ?? '';
    this.open = true;
    this.change.detectChanges();
  }

  close(): void {
    // The recovery code is shown once: it must be acknowledged, not dismissed by accident.
    if (this.working || this.recoveryCode) return;
    this.open = false;
    this.clearFields();
  }

  async switchTo(account: AccountSummary): Promise<void> {
    if (!(await confirmed(`${this.tr('Passare a')} ${this.label(account)}? ${this.tr('Repertica Studio si riavvia e le modifiche non salvate vanno perse.')}`))) return;
    await this.run(() => accountsApi.switchTo(account.id));
  }

  async add(): Promise<void> {
    const name = this.newName.trim();
    if (!name || this.working || this.disabled) return;
    if (!(await confirmed(`${this.tr('Creare l’account e aprirlo?')} ${this.tr('Repertica Studio si riavvia e le modifiche non salvate vanno perse.')}`))) return;
    await this.run(() => accountsApi.add(name));
  }

  async rename(): Promise<void> {
    const name = this.name.trim();
    if (!name || this.working) return;
    await this.run(async () => {
      await accountsApi.rename(name);
      await this.reload();
      this.notice = this.tr('Nome salvato.');
    });
  }

  async savePin(): Promise<void> {
    if (this.working || !validPin(this.pin)) return;
    if (this.pin !== this.repeat) { this.error = this.tr('I PIN non coincidono.'); return; }
    await this.run(async () => {
      this.recoveryCode = await accountsApi.setPin(this.pin, this.active?.has_pin ? this.currentPin : null);
      this.clearFields();
      await this.reload();
      this.notice = this.tr('PIN salvato.');
    });
  }

  async removeOwnPin(): Promise<void> {
    await this.run(async () => {
      await accountsApi.removePin(this.currentPin);
      this.clearFields();
      await this.reload();
      this.notice = this.tr('PIN rimosso.');
    });
  }

  async lock(): Promise<void> {
    if (!(await confirmed(`${this.tr('Bloccare l’account?')} ${this.tr('Repertica Studio si riavvia e le modifiche non salvate vanno perse.')}`))) return;
    await this.run(() => accountsApi.lock());
  }

  askRemove(account: AccountSummary): void {
    this.error = this.notice = '';
    this.removePin = '';
    if (account.has_pin) { this.removing = this.removing === account.id ? '' : account.id; return; }
    void this.remove(account);
  }

  async remove(account: AccountSummary): Promise<void> {
    if (!(await confirmed(`${this.tr('Rimuovere dall’elenco l’account')} ${this.label(account)}? ${this.tr('I suoi file restano sul computer.')}`))) return;
    await this.run(async () => {
      const folder = await accountsApi.remove(account.id, account.has_pin ? this.removePin : null);
      this.removing = this.removePin = '';
      await this.reload();
      this.notice = `${this.tr('Account rimosso dall’elenco. I file sono conservati in:')} ${folder}`;
    });
  }

  private async reload(): Promise<void> {
    try { this.overview = await accountsApi.overview(); }
    catch (error) { this.error = accountErrorText(error, key => this.tr(key)); }
    this.change.detectChanges();
  }

  private clearFields(): void { this.pin = this.repeat = this.currentPin = this.removePin = this.removing = this.newName = ''; }

  private async run(action: () => Promise<void>): Promise<void> {
    this.working = true;
    this.error = this.notice = '';
    this.change.detectChanges();
    try { await action(); }
    catch (error) { this.error = accountErrorText(error, key => this.tr(key)); }
    finally { this.working = false; this.change.detectChanges(); }
  }
}
