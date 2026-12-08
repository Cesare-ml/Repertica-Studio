import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { save } from '@tauri-apps/plugin-dialog';
import { AiCostsComponent, JOB_STATUS_LABELS } from './ai-costs.component';
import { AiStudioService } from './ai-studio.service';
import {
  ASSET_LABELS, ASSET_STATE_LABELS, EFFORT_LABELS, EPISTEMIC_LABELS, OPERATION_LABELS, analysisApprovalLabel, dataLines, errorCode, errorKey,
  formatUsd, isActive, replacesText, textOf, validLanguage, wordCount,
  type AiArtwork, type AiModel, type AiOperation, type AiRun, type AiStartInput, type AiUsage,
} from './ai-studio';
import { aiText } from './ai-i18n';
import { confirmed } from './confirm-dialog';
import type { AppLanguage } from './i18n';
import type { Artwork } from './models';

type Tab = AiOperation | 'costs';
interface Draft { runId: string; poemIt: string; poemEn: string; title: string; subtitle: string; description: string; poeticText: string; assets: Set<string>; }
interface CurrentTexts { itSubtitle: string; itPoem: string; enSubtitle: string; enPoem: string; }
const POLL_MS = 3000;
const LANGUAGE_NAMES: Record<string, string> = { en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch' };

/**
 * Curatorial analysis, poetic text and translations of one artwork. Analyses are validated and saved automatically;
 * poems and translations are reviewed by the artist. Work started here goes on when the window is closed.
 */
@Component({
  selector: 'rp-ai-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule, AiCostsComponent],
  styles: [`
    .ai-overlay{position:fixed;inset:0;z-index:150;display:flex;justify-content:center;align-items:center;padding:24px;background:#1e302bac}
    .ai-dialog{display:flex;flex-direction:column;width:min(100%,900px);max-height:calc(100vh - 48px);background:#fff;border-radius:18px;box-shadow:0 20px 70px #142c2866;overflow:hidden}
    header{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;padding:22px 26px 12px}
    header h2{margin:3px 0 0;font:500 23px Georgia,'Times New Roman',serif;color:#253d36;overflow-wrap:anywhere}
    .eyebrow{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#8b968e}
    .close{background:#f3f4f0;border:0;color:#7b8980;width:32px;height:32px;border-radius:50%;font-size:22px;flex:none}
    nav{display:flex;gap:4px;padding:0 26px;border-bottom:1px solid #eceee8}
    nav button{border:0;background:none;padding:10px 14px;font-size:13px;font-weight:600;color:#5c6764;border-bottom:3px solid transparent}
    nav button.active{color:#244d42;border-bottom-color:#517c6a}
    .body{overflow-y:auto;padding:18px 26px 26px;font-size:12px;color:#52685b}
    .msg{border-radius:9px;padding:11px 13px;margin:0 0 12px;border:1px solid #d5e5d5;background:#edf5ed;color:#306544}
    .msg.error{border-color:#ebcec8;background:#fcf1ef;color:#8a463b}
    .msg.warn{border-color:#ece4cd;background:#faf5e8;color:#806d41}
    label{display:flex;flex-direction:column;gap:6px;font-size:11px;font-weight:700;color:#586b5e;margin-bottom:11px;min-width:0}
    label.check{flex-direction:row;align-items:center;gap:8px;font-weight:600}
    input[type=text],select,textarea{background:#fff;border:1px solid #dce2db;border-radius:9px;padding:10px 12px;color:#21392d;font-family:inherit;font-size:12px;font-weight:400;line-height:1.5;width:100%;min-width:0}
    textarea{resize:vertical}
    .row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}
    .checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:0 12px;margin-top:10px}
    details{border:1px solid #e3e6e0;border-radius:10px;padding:10px 13px;margin:0 0 12px}
    summary{cursor:pointer;font-weight:700;color:#4d5f56}
    button.action{border:1px solid #dddcd6;background:#fff;color:#4a5751;border-radius:9px;padding:10px 16px;font-weight:600;font-size:12px}
    button.primary{background:#285343;border-color:#285343;color:#fff}
    button:disabled{opacity:.5}
    .actions{display:flex;flex-wrap:wrap;gap:9px;align-items:center;margin:8px 0}
    .note{font-size:11px;color:#8b968e;margin:4px 0}
    .results{border-top:1px solid #eceee8;margin-top:18px;padding-top:14px}
    .results h3{font-size:14px;color:#284d3b;margin:0 0 9px}
    .runs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}
    .runs button{border:1px solid #e2e6e0;border-radius:99px;background:#fff;color:#496154;padding:6px 12px;font-size:11px}
    .runs button.active{background:#dfe9e2;border-color:#517c6a}
    .current{font-size:11px;color:#8b968e;margin:-5px 0 11px;white-space:pre-wrap;max-height:90px;overflow:auto}
    .asset{border:1px solid #e3e9e0;border-radius:10px;padding:11px 13px;margin-bottom:9px}
    .asset header{padding:0;align-items:center}
    .asset h4{margin:0;font-size:13px;color:#253d36}
    .asset p{margin:7px 0}
    .asset details{border:0;padding:0;margin:0}
    .asset ul{padding-left:18px;margin:8px 0}
    .asset li{margin-bottom:6px}
    .tag{display:inline-block;border-radius:99px;background:#eceeea;color:#5f6e66;font-size:10px;font-weight:700;padding:2px 8px;margin-right:6px}
    .tag.review{background:#fbf0d9;color:#8a6414}
    dl{margin:8px 0}dt{font-weight:700;text-transform:capitalize}dd{margin:0 0 5px;overflow-wrap:anywhere}
    .working{display:flex;align-items:center;gap:10px}
    .spinner{width:16px;height:16px;border-radius:50%;border:2px solid #cbd8cf;border-top-color:#285343;animation:ai-spin 1s linear infinite;flex:none}
    @keyframes ai-spin{to{transform:rotate(360deg)}}
    @media (max-width:700px){.ai-overlay{padding:0}.ai-dialog{max-height:100dvh;height:100dvh;border-radius:0}.row{grid-template-columns:minmax(0,1fr)}}
  `],
  template: `
    <div class="ai-overlay" (click)="close()">
      <div class="ai-dialog" role="dialog" aria-modal="true" [attr.aria-label]="t('Assistente IA')" (click)="$event.stopPropagation()">
        <header>
          <div><div class="eyebrow">{{ artwork.code }} · {{ t('Assistente IA') }}</div><h2>{{ artwork.title }}</h2></div>
          <button type="button" class="close" (click)="close()" [attr.aria-label]="t('Chiudi')">×</button>
        </header>
        <nav role="tablist">
          <button type="button" role="tab" *ngFor="let item of tabs" [class.active]="tab === item" [attr.aria-selected]="tab === item" (click)="openTab(item)">{{ t(tabLabel(item)) }}</button>
        </nav>
        <div class="body">
          <div class="msg error" role="alert" *ngIf="error">{{ error }}</div>
          <div class="msg" role="status" *ngIf="notice">{{ notice }}</div>
          <rp-ai-costs *ngIf="tab === 'costs'" [language]="language"></rp-ai-costs>

          <ng-container *ngIf="tab !== 'costs' && data as d">
            <div class="msg warn" *ngIf="!ai.ready">{{ t('Le funzioni IA non sono disponibili ora: apri la scheda Costi per accedere o riprovare.') }}</div>
            <div class="msg warn" *ngIf="tab !== 'translation' && !d.hasImage">{{ t('Serve la copertina dell’opera.') }}</div>

            <ng-container *ngIf="tab === 'analysis'">
              <p>{{ t('Il modello guarda le fotografie e la scheda dell’opera e produce le sezioni della rubrica curatoriale di Gestionale Opere.') }}</p>
              <p class="note">{{ t('Le analisi con JSON valido vengono salvate automaticamente e puoi rileggerle qui.') }}</p>
              <p class="note" *ngIf="visibleRuns.length">{{ t('Per rifare l’analisi scegli un modello e premi Avvia l’analisi. I risultati precedenti restano disponibili.') }}</p>
              <label class="check" *ngIf="d.detailImages"><input type="checkbox" [(ngModel)]="includeDetails">{{ t('Includi le fotografie di dettaglio') }} ({{ d.detailImages }})</label>
              <label class="check" *ngIf="d.hasInterpretation"><input type="checkbox" [(ngModel)]="includeInterpretation">{{ t('Includi l’interpretazione dell’artista già salvata') }}</label>
              <label>{{ t('Intenzione dell’artista (facoltativa)') }}<textarea rows="2" maxlength="8000" [(ngModel)]="artistNote"></textarea></label>
              <details><summary>{{ t('Sezioni da produrre') }}: {{ wanted.size }} / {{ assetTypes.length }}</summary>
                <div class="checks"><label class="check" *ngFor="let type of assetTypes"><input type="checkbox" [checked]="wanted.has(type)" (change)="toggle(wanted, type)">{{ t(assetLabel(type)) }}</label></div>
              </details>
            </ng-container>

            <ng-container *ngIf="tab === 'poem'">
              <details><summary>{{ t('Testi attuali dell’opera') }}</summary>
                <div class="row">
                  <label>{{ t('Sottotitolo (italiano)') }}<input type="text" maxlength="400" [(ngModel)]="texts.itSubtitle" (ngModelChange)="textsDirty = true"></label>
                  <label>{{ t('Sottotitolo (inglese)') }}<input type="text" maxlength="400" [(ngModel)]="texts.enSubtitle" (ngModelChange)="textsDirty = true"></label>
                  <label>{{ t('Testo poetico (italiano)') }}<textarea rows="8" maxlength="8000" [(ngModel)]="texts.itPoem" (ngModelChange)="textsDirty = true"></textarea></label>
                  <label>{{ t('Testo poetico (inglese)') }}<textarea rows="8" maxlength="8000" [(ngModel)]="texts.enPoem" (ngModelChange)="textsDirty = true"></textarea></label>
                </div>
                <div class="actions"><button type="button" class="action" [disabled]="saving || !textsDirty" (click)="saveTexts()">{{ t('Salva le modifiche') }}</button></div>
              </details>
              <label>{{ t('Parole, versi o appunti da cui partire (facoltativo)') }}<textarea rows="3" maxlength="20000" [(ngModel)]="sources"></textarea></label>
              <label>{{ t('Indicazioni (facoltativo)') }}<input type="text" maxlength="2000" [(ngModel)]="direction"></label>
            </ng-container>

            <ng-container *ngIf="tab === 'translation'">
              <p>{{ t('Traduce dall’italiano titolo, sottotitolo, descrizione e testo poetico presenti nella scheda.') }}</p>
              <div class="row">
                <label>{{ t('Lingua di arrivo') }}<select [(ngModel)]="targetChoice">
                  <option *ngFor="let code of languageCodes" [value]="code">{{ languageName(code) }}</option>
                  <option value="other">{{ t('Altra lingua…') }}</option></select></label>
                <label *ngIf="targetChoice === 'other'">{{ t('Codice lingua') }}<input type="text" maxlength="12" placeholder="pt-br" [(ngModel)]="otherLanguage"></label>
              </div>
            </ng-container>

            <div class="row">
              <label>{{ t('Modello') }}<select [ngModel]="model" (ngModelChange)="chooseModel($event)">
                <option *ngFor="let item of models" [value]="item.id">{{ item.label }}</option></select></label>
              <label>{{ t('Livello di ragionamento') }}<select [(ngModel)]="effort">
                <option *ngFor="let item of efforts" [value]="item">{{ t(effortLabel(item)) }}</option></select></label>
            </div>
            <p class="note" *ngIf="selectedModel as m">{{ t('Prezzo per milione di token') }}: {{ price(m.input) }} {{ t('in ingresso') }}, {{ price(m.output) }} {{ t('in uscita') }}.
              <ng-container *ngIf="averageCost !== null"> {{ t('Costo medio finora di questa funzione con questo modello') }}: {{ usd(averageCost) }}.</ng-container></p>
            <p class="note">{{ t('Scheda e fotografie (senza dati nascosti dell’immagine) vengono inviate al servizio Repertica e a OpenAI. Le note private non vengono inviate.') }}</p>
            <div class="actions">
              <button type="button" class="action primary" [disabled]="!canStart" (click)="start()">{{ starting ? t('Invio in corso…') : t(startLabel) }}</button>
              <span class="note" *ngIf="budgetLeft !== null">{{ t('Disponibile questo mese') }}: {{ usd(budgetLeft) }}</span>
            </div>

            <section class="results" *ngIf="visibleRuns.length">
              <h3>{{ t('Risultati') }}</h3>
              <div class="runs"><button type="button" *ngFor="let item of visibleRuns" [class.active]="item.id === selected?.id" (click)="select(item)">
                {{ item.createdAt | date: 'dd/MM HH:mm' }} · {{ t(runLabel(item)) }}<ng-container *ngIf="item.language"> · {{ item.language }}</ng-container></button></div>

              <ng-container *ngIf="selected as run">
                <p class="note">{{ modelLabel(run.model) }} · {{ t(effortLabel(run.effort)) }}<ng-container *ngIf="run.costMicroUsd !== null"> · {{ t('Costo') }}: {{ usd(run.costMicroUsd) }}</ng-container>
                  <ng-container *ngIf="run.usage"> · {{ run.usage.inputTokens }} {{ t('token in ingresso') }}, {{ run.usage.outputTokens }} {{ t('in uscita') }}</ng-container></p>
                <div class="msg warn working" role="status" *ngIf="active(run)"><span class="spinner"></span><span>{{ t('In lavorazione: può richiedere alcuni minuti. Puoi chiudere questa finestra, il risultato ti aspetta qui.') }}
                  <ng-container *ngIf="pollError"> {{ pollError }}</ng-container></span></div>
                <div class="msg error" *ngIf="run.status === 'failed'">{{ t(failure(run)) }}</div>

                <ng-container *ngIf="run.status === 'completed' && run.result && draft?.runId === run.id">
                  <ng-container *ngIf="run.operation === 'poem'">
                    <div class="row">
                      <label>{{ t('Testo poetico (italiano)') }} · {{ words(draft!.poemIt) }} {{ t('parole') }}<textarea rows="12" maxlength="8000" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.poemIt" (ngModelChange)="draftDirty = true"></textarea></label>
                      <label>{{ t('Testo poetico (inglese)') }} · {{ words(draft!.poemEn) }} {{ t('parole') }}<textarea rows="12" maxlength="8000" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.poemEn" (ngModelChange)="draftDirty = true"></textarea></label>
                    </div>
                  </ng-container>

                  <ng-container *ngIf="run.operation === 'translation'">
                    <label>{{ t('Titolo') }}<input type="text" maxlength="240" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.title" (ngModelChange)="draftDirty = true"></label>
                    <div class="current" *ngIf="run.review === 'pending' && current(run).title">{{ t('Ora') }}: {{ current(run).title }}</div>
                    <label>{{ t('Sottotitolo') }}<input type="text" maxlength="400" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.subtitle" (ngModelChange)="draftDirty = true"></label>
                    <div class="current" *ngIf="run.review === 'pending' && current(run).subtitle">{{ t('Ora') }}: {{ current(run).subtitle }}</div>
                    <label>{{ t('Descrizione') }}<textarea rows="6" maxlength="40000" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.description" (ngModelChange)="draftDirty = true"></textarea></label>
                    <div class="current" *ngIf="run.review === 'pending' && current(run).description">{{ t('Ora') }}: {{ current(run).description }}</div>
                    <label>{{ t('Testo poetico') }}<textarea rows="8" maxlength="8000" [readonly]="run.review !== 'pending'" [(ngModel)]="draft!.poeticText" (ngModelChange)="draftDirty = true"></textarea></label>
                    <div class="current" *ngIf="run.review === 'pending' && current(run).poeticText">{{ t('Ora') }}: {{ current(run).poeticText }}</div>
                  </ng-container>

                  <ng-container *ngIf="run.operation === 'analysis'">
                    <div class="msg warn" *ngIf="run.result.missingAssetTypes?.length">{{ t('Sezioni non prodotte') }}: {{ assetList(run.result.missingAssetTypes) }}</div>
                    <article class="asset" *ngFor="let asset of run.result.record.assets">
                      <header><h4>{{ t(assetLabel(asset.asset_type)) }}</h4>
                        <label class="check" *ngIf="run.review === 'pending'"><input type="checkbox" [checked]="draft!.assets.has(asset.asset_type)" (change)="toggle(draft!.assets, asset.asset_type)">{{ t('Approva') }}</label></header>
                      <span class="tag">{{ t(stateLabel(asset.stato)) }}</span><span class="tag">{{ t('Confidenza') }} {{ asset.confidenza.generale | percent }}</span>
                      <p *ngIf="asset.sintesi">{{ asset.sintesi }}</p>
                      <details><summary>{{ t('Dettagli') }}</summary>
                        <dl *ngIf="asset.data"><ng-container *ngFor="let line of lines(asset.data)"><dt>{{ line.key }}</dt><dd>{{ line.value }}</dd></ng-container></dl>
                        <ul><li *ngFor="let claim of asset.affermazioni">
                          <span class="tag">{{ t(epistemicLabel(claim.livello_epistemico)) }}</span><span class="tag review" *ngIf="claim.richiede_revisione_umana">{{ t('Da controllare') }}</span>{{ claim.affermazione }}</li></ul>
                        <p class="note" *ngIf="asset.limiti?.length">{{ t('Limiti') }}: {{ asset.limiti.join(' · ') }}</p>
                      </details>
                    </article>
                    <article class="asset" *ngIf="run.result.record.revisione_trasversale as review">
                      <h4>{{ t('Revisione trasversale') }}</h4>
                      <p *ngIf="review.sintesi">{{ review.sintesi }}</p>
                      <p class="note" *ngIf="review.priorita_revisione_umana?.length">{{ t('Da controllare') }}: {{ review.priorita_revisione_umana.join(' · ') }}</p>
                      <p class="note" *ngIf="review.contraddizioni?.length">{{ t('Contraddizioni') }}: {{ review.contraddizioni.join(' · ') }}</p>
                    </article>
                  </ng-container>

                  <div class="actions">
                    <ng-container *ngIf="run.review === 'pending'">
                      <button type="button" class="action primary" [disabled]="saving || (run.operation === 'analysis' && !draft!.assets.size)" (click)="apply(run)">{{ run.operation === 'analysis' ? t('Approva le sezioni scelte') : t('Salva nell’opera') }}</button>
                      <button type="button" class="action" [disabled]="saving" (click)="discard(run)">{{ t('Scarta') }}</button>
                    </ng-container>
                    <button type="button" class="action" *ngIf="run.operation === 'analysis'" [disabled]="saving" (click)="exportRecord(run)">{{ t('Esporta il file JSON') }}</button>
                    <span class="note" *ngIf="run.review === 'applied'">{{ run.operation === 'analysis' ? t(analysisApproval(run)) : t('Salvato nell’opera') }}</span>
                    <span class="note" *ngIf="run.review === 'discarded'">{{ t('Scartato') }}</span>
                  </div>
                </ng-container>
              </ng-container>
            </section>
          </ng-container>
        </div>
      </div>
    </div>`,
})
export class AiAssistantComponent implements OnInit, OnDestroy {
  @Input({ required: true }) artwork!: Artwork;
  @Input() language: AppLanguage = 'it';
  @Output() closed = new EventEmitter<void>();
  /** The artwork's texts changed: the archive lists must be read again. */
  @Output() saved = new EventEmitter<void>();

  readonly tabs: Tab[] = ['analysis', 'poem', 'translation', 'costs'];
  readonly languageCodes = Object.keys(LANGUAGE_NAMES);
  tab: Tab = 'analysis';
  data: AiArtwork | null = null;
  usage: AiUsage | null = null;
  selected: AiRun | null = null;
  draft: Draft | null = null;
  draftDirty = false;
  texts: CurrentTexts = { itSubtitle: '', itPoem: '', enSubtitle: '', enPoem: '' };
  textsDirty = false;
  model = '';
  effort = '';
  includeDetails = true;
  includeInterpretation = true;
  artistNote = '';
  sources = '';
  direction = '';
  targetChoice = 'en';
  otherLanguage = '';
  wanted = new Set<string>();
  starting = false;
  saving = false;
  error = '';
  notice = '';
  pollError = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private destroyed = false;

  constructor(readonly ai: AiStudioService, private readonly change: ChangeDetectorRef) {}

  async ngOnInit(): Promise<void> {
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    try {
      await this.reload();
      await this.ai.refresh();
      this.wanted = new Set(this.assetTypes);
      this.openTab(this.tab);
      await this.readUsage();
    } catch (error) { this.fail(error); }
    this.draw();
  }
  ngOnDestroy(): void { this.destroyed = true; if (this.timer) clearInterval(this.timer); }

  // ------------------------------------------------------------------ labels
  t(key: string): string { return aiText(this.language, key); }
  tabLabel(tab: Tab): string { return tab === 'costs' ? 'Costi' : OPERATION_LABELS[tab]; }
  assetLabel(type: string): string { return ASSET_LABELS[type] ?? type; }
  stateLabel(state: string): string { return ASSET_STATE_LABELS[state] ?? state; }
  epistemicLabel(level: string): string { return EPISTEMIC_LABELS[level] ?? level; }
  effortLabel(effort: string): string { return EFFORT_LABELS[effort] ?? effort; }
  assetList(types: string[]): string { return types.map(type => this.t(this.assetLabel(type))).join(', '); }
  languageName(code: string): string { return LANGUAGE_NAMES[code] ?? code; }
  modelLabel(id: string): string { return this.models.find(m => m.id === id)?.label ?? id; }
  runLabel(run: AiRun): string {
    if (run.status !== 'completed') return JOB_STATUS_LABELS[run.status];
    if (run.review === 'discarded') return 'Scartato';
    if (run.review === 'applied') return run.operation === 'analysis' ? this.analysisApproval(run) : 'Salvato';
    return 'Da rivedere';
  }
  analysisApproval(run: AiRun): string { return analysisApprovalLabel(run.applied); }
  failure(run: AiRun): string { return errorKey(run.errorCode); }
  words(text: string): number { return wordCount(text); }
  lines(data: unknown) { return dataLines(data); }
  active(run: AiRun): boolean { return isActive(run); }
  usd(micro: number | null): string { return formatUsd(micro, this.language); }
  price(usdPerMillion: number): string { return formatUsd(usdPerMillion * 1_000_000, this.language); }

  // ------------------------------------------------------------------ form
  get assetTypes(): string[] { return this.ai.status?.assetTypes ?? Object.keys(ASSET_LABELS); }
  get models(): AiModel[] { return this.ai.status?.models ?? []; }
  get selectedModel(): AiModel | null { return this.models.find(m => m.id === this.model) ?? null; }
  get efforts(): string[] { return this.selectedModel?.efforts ?? []; }
  get target(): string { return (this.targetChoice === 'other' ? this.otherLanguage : this.targetChoice).trim().toLowerCase(); }
  get visibleRuns(): AiRun[] { return this.data?.runs.filter(r => r.operation === this.tab) ?? []; }
  get budgetLeft(): number | null {
    const budget = this.usage?.budget ?? this.ai.status?.budget;
    return budget ? Math.max(0, budget.budgetMicroUsd - budget.spentMicroUsd - budget.reservedMicroUsd) : null;
  }
  get averageCost(): number | null {
    return this.usage?.summary.find(row => row.operation === this.tab && row.model === this.model)?.averageMicroUsd ?? null;
  }
  get startLabel(): string {
    return this.tab === 'analysis' ? 'Avvia l’analisi' : this.tab === 'poem' ? 'Scrivi una poesia' : 'Traduci';
  }
  get canStart(): boolean {
    if (this.starting || !this.ai.ready || !this.data || !this.selectedModel || this.tab === 'costs') return false;
    if (this.visibleRuns.some(run => isActive(run) && (this.tab !== 'translation' || run.language === this.target))) return false;
    if (this.tab === 'translation') return validLanguage(this.target) && this.target !== 'it';
    return this.data.hasImage && (this.tab !== 'analysis' || this.wanted.size > 0);
  }

  openTab(tab: Tab): void {
    this.tab = tab;
    this.error = '';
    this.notice = '';
    if (tab === 'costs') return;
    const defaults = this.ai.status?.defaults[tab];
    if (defaults) { this.model = defaults.model; this.effort = defaults.effort; }
    const runs = this.visibleRuns;
    this.select(runs.find(r => r.review === 'pending' && r.status !== 'failed') ?? runs[0] ?? null);
  }
  chooseModel(id: string): void {
    this.model = id;
    if (!this.efforts.includes(this.effort)) this.effort = this.efforts.includes('medium') ? 'medium' : this.efforts[0] ?? '';
  }
  toggle(set: Set<string>, value: string): void {
    if (!set.delete(value)) set.add(value);
    if (set !== this.wanted) this.draftDirty = true;
  }

  // ------------------------------------------------------------------ work
  async start(): Promise<void> {
    if (!this.canStart || this.tab === 'costs') return;
    const input: AiStartInput = {
      artworkId: this.artwork.id, operation: this.tab, model: this.model, effort: this.effort,
      includeDetails: this.tab === 'analysis' && this.includeDetails,
      includeInterpretation: this.tab === 'analysis' && this.includeInterpretation,
    };
    if (this.tab === 'analysis') {
      input.autoApply = true;
      input.assetTypes = this.assetTypes.filter(type => this.wanted.has(type));
      input.artistNote = this.artistNote;
    } else if (this.tab === 'poem') {
      input.sources = this.sources;
      input.direction = this.direction;
    } else input.targetLanguage = this.target;
    this.starting = true;
    this.error = '';
    this.notice = '';
    this.draw();
    try {
      const run = await this.ai.start(input);
      await this.reload();
      this.select(this.data?.runs.find(r => r.id === run.id) ?? run);
      if (run.errorCode === 'sign_in_required') await this.ai.refresh();
      await this.readUsage();
    } catch (error) { this.fail(error); }
    finally { this.starting = false; this.draw(); }
  }

  select(run: AiRun | null): void {
    this.selected = run;
    this.pollError = '';
    if (!run || run.status !== 'completed' || !run.result) { this.draft = null; this.draftDirty = false; return; }
    if (this.draft?.runId === run.id && this.draftDirty && run.review === 'pending') return;
    const result = run.result, applied = run.review === 'applied' ? run.applied : null;
    const fields = applied ?? result.fields ?? {};
    this.draft = {
      runId: run.id,
      poemIt: applied?.poemIt ?? result.testo_poetico_it ?? '', poemEn: applied?.poemEn ?? result.testo_poetico_en ?? '',
      title: fields.title ?? '', subtitle: fields.subtitle ?? '', description: fields.description ?? '', poeticText: fields.poeticText ?? '',
      assets: new Set<string>(applied?.assetTypes ?? result.record?.assets?.map((a: { asset_type: string }) => a.asset_type) ?? []),
    };
    this.draftDirty = false;
  }

  /** The texts the artwork has now in the language of a translation. */
  current(run: AiRun): { title: string | null; description: string | null; subtitle: string | null; poeticText: string | null } {
    const language = run.language ?? 'en';
    const row = this.artwork.translations?.find(t => t.language.toLowerCase() === language);
    const text = textOf(this.data?.texts ?? [], language);
    return {
      title: (language === 'en' ? this.artwork.title_en : row?.title) ?? null,
      description: (language === 'en' ? this.artwork.description_en : row?.description) ?? null,
      subtitle: text.subtitle, poeticText: text.poeticText,
    };
  }

  async apply(run: AiRun): Promise<void> {
    const draft = this.draft;
    if (!draft || draft.runId !== run.id || this.saving) return;
    let replaces = false;
    if (run.operation === 'poem') {
      replaces = replacesText([[textOf(this.data?.texts ?? [], 'it').poeticText, draft.poemIt], [textOf(this.data?.texts ?? [], 'en').poeticText, draft.poemEn]]);
    } else if (run.operation === 'translation') {
      const now = this.current(run);
      replaces = replacesText([[now.title, draft.title], [now.subtitle, draft.subtitle], [now.description, draft.description], [now.poeticText, draft.poeticText]]);
    }
    this.saving = true;
    this.error = '';
    try {
      if (replaces && !(await confirmed(this.t('Il testo già presente nell’opera verrà sostituito. Continuare?')))) return;
      const input = run.operation === 'poem' ? { poemIt: draft.poemIt, poemEn: draft.poemEn }
        : run.operation === 'translation' ? { title: draft.title, subtitle: draft.subtitle, description: draft.description, poeticText: draft.poeticText }
          : { assetTypes: [...draft.assets] };
      const updated = await this.ai.apply(run.id, input);
      this.draftDirty = false;
      await this.reload();
      this.select(updated);
      this.notice = run.operation === 'analysis' ? this.t('Analisi approvata.') : this.t('Salvato nell’opera.');
      if (run.operation !== 'analysis') this.saved.emit();
    } catch (error) { this.fail(error); }
    finally { this.saving = false; this.draw(); }
  }

  async discard(run: AiRun): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    try {
      if (!(await confirmed(this.t('Scartare questo risultato?')))) return;
      const updated = await this.ai.discard(run.id);
      this.draftDirty = false;
      await this.reload();
      this.select(updated);
    } catch (error) { this.fail(error); }
    finally { this.saving = false; this.draw(); }
  }

  async exportRecord(run: AiRun): Promise<void> {
    this.error = '';
    try {
      const destination = await save({ defaultPath: `analisi-${this.artwork.code.replace(/[^\w-]+/g, '-')}.jsonl`,
        filters: [{ name: 'JSON Lines', extensions: ['jsonl'] }] });
      if (!destination) return;
      await this.ai.exportAnalysis(run.id, destination);
      this.notice = this.t('File salvato.');
    } catch (error) { this.fail(error); }
    this.draw();
  }

  async saveTexts(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.error = '';
    try {
      await this.ai.saveText(this.artwork.id, 'it', this.texts.itSubtitle || null, this.texts.itPoem || null);
      await this.ai.saveText(this.artwork.id, 'en', this.texts.enSubtitle || null, this.texts.enPoem || null);
      this.textsDirty = false;
      await this.reload();
      this.notice = this.t('Salvato nell’opera.');
      this.saved.emit();
    } catch (error) { this.fail(error); }
    finally { this.saving = false; this.draw(); }
  }

  async close(): Promise<void> {
    if ((this.draftDirty || this.textsDirty) && !(await confirmed(this.t('Ci sono modifiche non salvate. Chiudere comunque?')))) return;
    this.closed.emit();
  }
  @HostListener('window:keydown.escape')
  onEscape(): void { void this.close(); }

  // ------------------------------------------------------------------ data
  private async reload(): Promise<void> {
    this.data = await this.ai.artwork(this.artwork.id);
    if (this.textsDirty) return;
    const it = textOf(this.data.texts, 'it'), en = textOf(this.data.texts, 'en');
    this.texts = { itSubtitle: it.subtitle ?? '', itPoem: it.poeticText ?? '', enSubtitle: en.subtitle ?? '', enPoem: en.poeticText ?? '' };
  }
  private async readUsage(): Promise<void> {
    if (!this.ai.ready) return;
    try { this.usage = await this.ai.usage(); } catch { /* the figures are a help: the Costs tab reports errors */ }
  }
  /** Reads the state of the requests that are still being worked on. */
  private async tick(): Promise<void> {
    const waiting = this.data?.runs.filter(isActive) ?? [];
    if (this.polling || this.starting || !waiting.length) return;
    this.polling = true;
    try {
      for (const run of waiting) {
        const updated = await this.ai.poll(run.id);
        if (this.destroyed || !this.data) return;
        this.data.runs = this.data.runs.map(r => r.id === updated.id ? updated : r);
        this.pollError = '';
        if (this.selected?.id === updated.id) this.select(updated);
        if (!isActive(updated)) await this.readUsage();
      }
    } catch (error) {
      const code = errorCode(error);
      this.pollError = this.t(errorKey(code));
      if (code === 'sign_in_required') await this.ai.refresh();
    } finally { this.polling = false; this.draw(); }
  }
  private fail(error: unknown): void {
    const code = errorCode(error);
    this.error = code ? this.t(errorKey(code)) : `${this.t('Operazione non riuscita.')} ${String(error)}`;
  }
  private draw(): void { if (!this.destroyed) this.change.detectChanges(); }
}
