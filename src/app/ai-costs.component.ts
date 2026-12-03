import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, Input, OnDestroy, OnInit } from '@angular/core';
import { AiStudioService } from './ai-studio.service';
import { OPERATION_LABELS, errorCode, errorKey, formatUsd, type AiJobRow, type AiUsage } from './ai-studio';
import { aiText } from './ai-i18n';
import type { AppLanguage } from './i18n';

export const JOB_STATUS_LABELS: Record<string, string> = {
  sending: 'Invio in corso', uncertain: 'Verifica in corso', queued: 'In coda', running: 'In lavorazione',
  completed: 'Completata', failed: 'Non riuscita', unknown: 'Esito incerto',
};

/** Access state of the AI features and what they have cost this month. */
@Component({
  selector: 'rp-ai-costs',
  standalone: true,
  imports: [CommonModule],
  styles: [`
    :host{display:block;font-size:12px;color:#52685b}
    p{margin:6px 0 12px}
    .error{color:#8a463b;background:#fcf1ef;border:1px solid #ebcec8;border-radius:9px;padding:10px 12px}
    button{border:1px solid #dddcd6;background:#fff;color:#4a5751;border-radius:9px;padding:9px 15px;font-weight:600;font-size:12px}
    button.primary{background:#285343;border-color:#285343;color:#fff}
    button:disabled{opacity:.5}
    .figures{display:flex;flex-wrap:wrap;gap:10px;margin:8px 0 10px}
    .figure{flex:1 1 130px;border:1px solid #e3e9e0;border-radius:10px;padding:11px 13px;background:#fbfcfa}
    .figure b{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:#8b968e;margin-bottom:4px}
    .figure strong{font-size:17px;color:#234f3c;font-variant-numeric:tabular-nums}
    progress{width:100%;height:8px;accent-color:#285343}
    .scroll{overflow-x:auto;margin:12px 0}
    table{width:100%;border-collapse:collapse;text-align:left}
    th{font-size:10px;text-transform:uppercase;color:#8b968e;padding:7px 8px;white-space:nowrap}
    td{border-top:1px solid #f1f0ec;padding:8px;vertical-align:top}
    td.money{font-variant-numeric:tabular-nums;white-space:nowrap}
    h4{margin:16px 0 4px;font-size:12px;color:#284d3b}
    .note{font-size:11px;color:#8b968e}
  `],
  template: `
    <p class="error" role="alert" *ngIf="error">{{ error }}</p>
    <p *ngIf="ai.state === 'loading'">{{ t('Controllo in corso…') }}</p>
    <ng-container *ngIf="ai.state === 'signed_out'">
      <p>{{ t('Per usare le funzioni IA accedi con il tuo account Repertica.') }}</p>
      <button type="button" class="primary" [disabled]="busy" (click)="signIn()">{{ busy ? t('Completa l’accesso nel browser…') : t('Accedi con Repertica') }}</button>
    </ng-container>
    <p *ngIf="ai.state === 'not_enabled'">{{ t('Le funzioni IA sono in prova: questo account Repertica non è abilitato.') }}</p>
    <ng-container *ngIf="ai.state === 'unavailable'">
      <p>{{ t('Il servizio IA non è raggiungibile in questo momento.') }}</p>
      <button type="button" [disabled]="busy" (click)="load()">{{ t('Riprova') }}</button>
    </ng-container>

    <ng-container *ngIf="ai.state === 'ready' && usage as u">
      <div class="figures">
        <div class="figure"><b>{{ t('Speso questo mese') }}</b><strong>{{ usd(u.budget.spentMicroUsd) }}</strong></div>
        <div class="figure" *ngIf="u.budget.reservedMicroUsd"><b>{{ t('Prenotato (in corso)') }}</b><strong>{{ usd(u.budget.reservedMicroUsd) }}</strong></div>
        <div class="figure"><b>{{ t('Limite del mese') }}</b><strong>{{ usd(u.budget.budgetMicroUsd) }}</strong></div>
      </div>
      <progress [max]="u.budget.budgetMicroUsd" [value]="u.budget.spentMicroUsd + u.budget.reservedMicroUsd" [attr.aria-label]="t('Speso questo mese')"></progress>

      <ng-container *ngIf="u.summary.length">
        <h4>{{ t('Quanto costa ogni funzione') }}</h4>
        <div class="scroll"><table>
          <thead><tr><th>{{ t('Funzione') }}</th><th>{{ t('Modello') }}</th><th>{{ t('Richieste') }}</th><th>{{ t('Costo medio') }}</th><th>{{ t('Totale') }}</th></tr></thead>
          <tbody><tr *ngFor="let row of u.summary">
            <td>{{ t(operations[row.operation]) }}</td><td>{{ modelLabel(row.model) }}</td><td>{{ row.completed }} / {{ row.jobs }}</td>
            <td class="money">{{ usd(row.averageMicroUsd) }}</td><td class="money">{{ usd(row.costMicroUsd) }}</td>
          </tr></tbody>
        </table></div>
      </ng-container>

      <ng-container *ngIf="u.recent.length">
        <h4>{{ t('Ultime richieste') }}</h4>
        <div class="scroll"><table>
          <thead><tr><th>{{ t('Data') }}</th><th>{{ t('Funzione') }}</th><th>{{ t('Opera') }}</th><th>{{ t('Modello') }}</th><th>{{ t('Stato') }}</th><th>{{ t('Costo') }}</th></tr></thead>
          <tbody><tr *ngFor="let job of u.recent.slice(0, 15)">
            <td>{{ job.createdAt | date: 'dd/MM HH:mm' }}</td><td>{{ t(operations[job.operation]) }}</td><td>{{ job.artworkLabel || '—' }}</td>
            <td>{{ modelLabel(job.model) }}</td><td>{{ statusText(job) }}</td><td class="money">{{ usd(job.costMicroUsd) }}</td>
          </tr></tbody>
        </table></div>
      </ng-container>
      <p *ngIf="!u.recent.length">{{ t('Nessuna richiesta finora.') }}</p>

      <button type="button" [disabled]="busy" (click)="load()">{{ t('Aggiorna') }}</button>
      <p class="note">{{ t('Costi calcolati dai token dichiarati da OpenAI, con i prezzi controllati il') }} {{ ai.status?.pricesCheckedOn }}. {{ t('Il mese è quello solare: fa fede il pannello di OpenAI.') }}</p>
    </ng-container>`,
})
export class AiCostsComponent implements OnInit, OnDestroy {
  @Input() language: AppLanguage = 'it';
  readonly operations = OPERATION_LABELS;
  usage: AiUsage | null = null;
  busy = false;
  error = '';
  private destroyed = false;

  constructor(readonly ai: AiStudioService, private readonly change: ChangeDetectorRef) {}
  t(key: string): string { return aiText(this.language, key); }
  usd(micro: number | null): string { return formatUsd(micro, this.language); }
  modelLabel(id: string): string { return this.ai.status?.models.find(m => m.id === id)?.label ?? id; }
  statusText(job: AiJobRow): string { return this.t(JOB_STATUS_LABELS[job.status] ?? job.status); }

  ngOnInit(): void { void this.load(); }
  ngOnDestroy(): void { this.destroyed = true; }

  async load(): Promise<void> { await this.during(async () => { await this.ai.refresh(); await this.readUsage(); }); }
  async signIn(): Promise<void> { await this.during(async () => { await this.ai.signIn(); await this.readUsage(); }); }

  private async readUsage(): Promise<void> { this.usage = this.ai.ready ? await this.ai.usage() : null; }

  private async during(work: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.draw();
    try { await work(); }
    catch (error) { this.error = this.t(errorKey(errorCode(error))); }
    finally { this.busy = false; this.draw(); }
  }
  private draw(): void { if (!this.destroyed) this.change.detectChanges(); }
}
