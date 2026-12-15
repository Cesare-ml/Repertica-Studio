import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { api } from './api';
import { confirmed } from './confirm-dialog';
import { translate, type AppLanguage } from './i18n';
import type { Artwork, ImportedArtworkDetails, ImportedArtworkRevision } from './models';

type FieldKind = 'text' | 'date' | 'number' | 'boolean' | 'json' | 'status' | 'varnish';
interface Field { key: string; label: string; kind: FieldKind; }
interface Editor { section: string; id: string | null; fields: Field[]; values: Record<string,string>; initial: Record<string,string>; }
const f = (key: string, label: string, kind: FieldKind = 'text'): Field => ({ key, label, kind });

const FIELDS: Record<string, Field[]> = {
  opera: [f('stato_locale','Stato attuale','status'), f('sottotitolo','Sottotitolo'),
    f('sottotitolo_en','Sottotitolo in inglese'),
    f('testo_poetico','Testo poetico'), f('testo_poetico_en','Testo poetico in inglese'),
    f('data_inizio_realizzazione','Data inizio realizzazione','date'), f('data_fine_realizzazione','Data fine realizzazione','date'),
    f('mese_realizzazione','Mese di realizzazione','number'), f('giorno_realizzazione','Giorno di realizzazione','number'),
    f('supporto_dettaglio','Dettaglio supporto'), f('opera_unica','Opera unica','boolean'), f('note_private','Note private'),
    f('cornice_descrizione','Descrizione cornice'), f('vernice_finale','Tipo di vernice','varnish'),
    f('pubblica_sul_sito','Indicazione per il sito (solo archivio)','boolean'), f('video_tipo','Tipo video'), f('video_url','Indirizzo video'),
    f('video_embed_url','Indirizzo incorporamento video'), f('video_mostra_sul_sito','Indicazione video per il sito (solo archivio)','boolean')],
  asset: [f('titolo','Titolo'), f('descrizione','Descrizione'), f('contenuto_testo','Testo dell’analisi'), f('contenuto_json','Dettagli strutturati','json')],
  analisi: [f('sintesi_breve','Sintesi breve'), f('testo_ricerca','Testo per la ricerca'), f('parole_chiave','Parole chiave','json'),
    f('tag_archivio','Tag archivio','json'), f('analisi_corrente_json','Dettagli strutturati','json')],
  interpretazioni: [f('titolo','Titolo'),f('significato_personale','Significato personale'),f('intenzione_opera','Intenzione dell’opera'),
    f('contesto_personale','Contesto personale'),f('contesto_serie','Contesto della serie'),f('simboli_spiegati','Simboli','json'),
    f('temi_dichiarati','Temi','json'),f('note_private','Note private')],
  sintesi: [f('titolo','Titolo'),f('sintesi_breve','Sintesi breve'),f('testo_catalogo','Testo catalogo'),
    f('testo_collezionista','Testo collezionista'),f('testo_social','Testo social'),f('testo_tecnico','Testo tecnico'),
    f('testo_poetico_curatoriale','Testo poetico curatoriale'),f('contenuto_json','Dettagli strutturati','json')],
  dna: [f('dna_json','Dettagli strutturati','json'), ...['figurazione','astrazione','simbolismo','narrativita','spiritualita',
    'tensione_emotiva','luminosita','contrasto','calore_cromatico','densita_compositiva','complessita_tecnica','matericita',
    'monumentalita','intimita','forza_curatoriale','confidenza_generale'].map(key => f(key,key.replaceAll('_',' '),'number'))],
  bozze: [f('rationale','Motivazione'),f('proposed_changes','Modifiche proposte','json'),f('change_summary','Riepilogo modifiche','json'),f('visual_evidence','Evidenze visive','json')],
  eventi: [f('titolo','Titolo'),f('descrizione','Descrizione'),f('dati_evento','Dettagli strutturati','json')],
  cronologia: [f('titolo','Titolo'),f('descrizione','Descrizione'),f('dati_evento','Dettagli strutturati','json')],
  tag: [f('nome','Nome'),f('tipo','Tipo')],
};
const SECTIONS = [
  { key:'analisi',label:'Analisi riepilogative' }, { key:'interpretazioni',label:'Interpretazioni' },
  { key:'sintesi',label:'Sintesi curatoriali' }, { key:'dna',label:'Profilo dell’opera' },
  { key:'tag',label:'Tag e serie' }, { key:'bozze',label:'Bozze' }, { key:'eventi',label:'Eventi dell’opera' },
  { key:'cronologia',label:'Cronologia importata' }
];
const STATUS: Record<string,string> = { DISPONIBILE:'Disponibile', RISERVATA:'Riservata', VENDUTA:'Venduta', DONATA:'Donata',
  COLLEZIONE_PRIVATA:'Collezione privata', IN_LAVORAZIONE:'In lavorazione', ARCHIVIATA:'In archivio' };

@Component({
  selector: 'rp-imported-data-editor', standalone: true, imports: [CommonModule, FormsModule],
  styles: [`
    .ie-section{border-top:1px solid #475569;padding-top:12px;font-size:13px;overflow-wrap:anywhere}
    .ie-section details{margin-top:8px}.ie-section summary{cursor:pointer;font-weight:600}
    .ie-section pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;color:#cbd5e1}
    .ie-meta{color:#cbd5e1;font-size:12px}.ie-actions{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
    .ie-section button{font:inherit;font-size:12px;padding:7px 10px;border-radius:9px;border:1px solid #94a3b8;background:#1e293b;color:#fff;cursor:pointer}
    .ie-section button:disabled{opacity:.5;cursor:default}.ie-section button.ie-primary{background:#e2e8f0;color:#0f172a}
    .ie-form{display:grid;gap:10px;margin:12px 0;padding:12px;border:1px solid #64748b;border-radius:12px;background:#0f172a}
    .ie-form label{display:grid;gap:4px}.ie-form input,.ie-form textarea,.ie-form select{box-sizing:border-box;width:100%;border:1px solid #64748b;border-radius:8px;background:#f8fafc;color:#0f172a;padding:8px;font:inherit}
    .ie-form textarea{resize:vertical;min-height:70px}.ie-form textarea.ie-json{min-height:180px;font-family:monospace;font-size:12px}
    .ie-error{padding:10px;border-radius:8px;background:#7f1d1d;color:#fff;white-space:pre-wrap}.ie-success{color:#a7f3d0}
    .ie-value{white-space:pre-wrap;margin:3px 0 10px;color:#e2e8f0}.ie-list{padding:0;list-style:none}.ie-list li{margin-bottom:8px}
  `],
  template: `
  <section class="ie-section">
    <h3>{{ tr(details.data['studio_online'] ? 'Dati di Studio Online' : 'Dati importati dal Gestionale') }}</h3>
    <p class="ie-meta">{{ tr('Le modifiche sono salvate solo in questo archivio Desktop.') }}</p>
    <p class="ie-meta">{{ tr('L’indicazione sul sito è locale e può non essere aggiornata. Modificarla non pubblica né modifica l’opera sul sito.') }}</p>
    <p *ngIf="details.source_status" class="ie-meta">{{ tr(details.data['studio_online'] ? 'Stato in Studio Online' : 'Stato originale nel Gestionale') }}: {{ statusText(details.source_status) }}</p>
    <p *ngIf="error" class="ie-error" role="alert">{{ error }}</p><p *ngIf="notice" class="ie-success" role="status">{{ notice }}</p>
    <details open>
      <summary>{{ tr('Testi e dati aggiuntivi') }}</summary>
      <div class="ie-actions"><button type="button" (click)="startEdit('opera', null)" [disabled]="!!editor || busy">{{ tr('Modifica dati aggiuntivi') }}</button></div>
      <ng-container *ngIf="isEditing('opera', null)" [ngTemplateOutlet]="editForm"></ng-container>
      <ng-container *ngFor="let field of sourceFields">
        <ng-container *ngIf="sourceValue(field.key) as value"><b>{{ tr(field.label) }}</b><p class="ie-value">{{ value }}</p></ng-container>
      </ng-container>
      <p class="ie-meta">{{ tr('Titolo, tecnica, misure e descrizione si modificano nella scheda principale dell’opera.') }}</p>
    </details>
    <details *ngIf="items('asset').length">
      <summary>{{ tr('Analisi e conoscenza') }} ({{ items('asset').length }})</summary>
      <details *ngFor="let asset of items('asset')">
        <summary>{{ asset['titolo'] || asset['tipo_asset'] }} <span class="ie-meta">· {{ asset['stato'] }} · {{ asset['stato_freschezza'] }}</span></summary>
        <p class="ie-meta">{{ asset['fonte'] }} · {{ asset['modello_utilizzato'] }} · {{ asset['data_creazione'] }}</p>
        <div class="ie-actions"><button type="button" (click)="startEdit('asset', asset)" [disabled]="!!editor || busy">{{ tr('Modifica analisi') }}</button></div>
        <ng-container *ngIf="isEditing('asset', asset)" [ngTemplateOutlet]="editForm"></ng-container>
        <pre *ngIf="asset['contenuto_testo']">{{ asset['contenuto_testo'] }}</pre>
        <details *ngIf="asset['contenuto_json']"><summary>{{ tr('Dettagli strutturati') }}</summary><pre>{{ asset['contenuto_json'] | json }}</pre></details>
      </details>
    </details>
    <ng-container *ngFor="let section of sections">
      <details *ngIf="items(section.key).length">
        <summary>{{ tr(section.label) }} ({{ items(section.key).length }})</summary>
        <details *ngFor="let item of items(section.key)">
          <summary>{{ itemTitle(item, section.label) }}</summary>
          <div class="ie-actions"><button type="button" (click)="startEdit(section.key, item)" [disabled]="!!editor || busy">{{ tr('Modifica') }}</button></div>
          <ng-container *ngIf="isEditing(section.key, item)" [ngTemplateOutlet]="editForm"></ng-container>
          <pre>{{ item | json }}</pre>
        </details>
      </details>
    </ng-container>
    <details><summary>{{ tr('Altri dati importati') }}</summary><pre>{{ details.data | json }}</pre></details>
    <details (toggle)="historyToggled($event)"><summary>{{ tr('Versioni precedenti') }}</summary>
      <p class="ie-meta">{{ tr('Ogni salvataggio conserva i dati precedenti di questa opera.') }}</p>
      <p *ngIf="!history.length">{{ tr('Nessuna versione precedente') }}</p>
      <ul class="ie-list"><li *ngFor="let version of history">
        <span>{{ version.saved_at | date:'short' }} · {{ sectionLabel(version.section) }}<ng-container *ngIf="version.item_id"> #{{ version.item_id }}</ng-container></span>
        <div class="ie-actions"><button type="button" [disabled]="!!editor || busy" (click)="restore(version)">{{ tr('Ripristina questa versione') }}</button></div>
      </li></ul>
    </details>
    <ng-template #editForm>
      <div class="ie-form" *ngIf="editor as e">
        <p class="ie-meta">{{ tr('Le informazioni di provenienza restano associate alla versione originale.') }}</p>
        <ng-container *ngFor="let field of e.fields">
          <label><span>{{ tr(field.label) }}</span>
            <small *ngIf="field.key === 'pubblica_sul_sito' || field.key === 'video_mostra_sul_sito'" class="ie-meta">{{ tr('L’indicazione sul sito è locale e può non essere aggiornata. Modificarla non pubblica né modifica l’opera sul sito.') }}</small>
            <select *ngIf="field.kind === 'status'" [(ngModel)]="e.values[field.key]">
              <option *ngFor="let s of statuses" [value]="s">{{ statusText(s) }}</option>
            </select>
            <select *ngIf="field.kind === 'boolean'" [(ngModel)]="e.values[field.key]">
              <option value="">{{ tr('Non indicato') }}</option><option value="true">{{ tr('Sì') }}</option><option value="false">{{ tr('No') }}</option>
            </select>
            <select *ngIf="field.kind === 'varnish'" [(ngModel)]="e.values[field.key]">
              <option value="">{{ tr('Non indicato') }}</option><option value="OPACA">{{ tr('Opaca') }}</option><option value="LUCIDA">{{ tr('Lucida') }}</option><option value="SATINATA">{{ tr('Satinata') }}</option>
            </select>
            <input *ngIf="field.kind === 'date'" type="date" [(ngModel)]="e.values[field.key]">
            <input *ngIf="field.kind === 'number'" type="number" step="any" [(ngModel)]="e.values[field.key]">
            <textarea *ngIf="field.kind === 'text' || field.kind === 'json'" [class.ie-json]="field.kind === 'json'" [(ngModel)]="e.values[field.key]"></textarea>
          </label>
        </ng-container>
        <p *ngIf="hasJson(e)" class="ie-meta">{{ tr('I dettagli strutturati usano il formato JSON; identità e provenienza non sono modificabili.') }}</p>
        <div class="ie-actions"><button class="ie-primary" type="button" [disabled]="busy" (click)="save()">{{ tr('Salva modifiche') }}</button>
          <button type="button" [disabled]="busy" (click)="cancelEdit()">{{ tr('Annulla') }}</button></div>
      </div>
    </ng-template>
  </section>`
})
export class ImportedDataEditorComponent implements OnChanges {
  @Input({required:true}) artwork!: Artwork;
  @Input({required:true}) details!: ImportedArtworkDetails;
  @Input() language: AppLanguage = 'it';
  @Output() updated = new EventEmitter<ImportedArtworkDetails>();
  @Output() editingChange = new EventEmitter<boolean>();
  readonly sourceFields = FIELDS['opera'].filter(x => x.key !== 'stato_locale');
  readonly sections = SECTIONS;
  readonly statuses = Object.keys(STATUS);
  editor: Editor | null = null;
  history: ImportedArtworkRevision[] = [];
  error = ''; notice = ''; busy = false;

  ngOnChanges(): void { this.history = []; }
  tr(text: string): string { return translate(text,this.language); }
  statusText(status: string): string { return this.tr(STATUS[status] ?? status); }
  sectionLabel(section: string): string { return this.tr(section === 'opera' ? 'Dati aggiuntivi' : section === 'asset' ? 'Analisi' : SECTIONS.find(s => s.key === section)?.label ?? section); }
  items(section: string): Record<string,unknown>[] {
    const value = this.details.data[section];
    return Array.isArray(value) ? value.filter((item): item is Record<string,unknown> => !!item && typeof item === 'object' && !Array.isArray(item)) : [];
  }
  sourceValue(key: string): string {
    const value = this.details.data.opera?.[key];
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'boolean') return this.tr(value ? 'Sì' : 'No');
    return typeof value === 'string' || typeof value === 'number' ? String(value) : JSON.stringify(value);
  }
  itemTitle(item: Record<string,unknown>, fallback: string): string {
    return String(item['titolo'] || item['nome'] || item['tipo_evento'] || item['tipo_asset'] || item['id'] || this.tr(fallback));
  }
  hasJson(editor: Editor): boolean { return editor.fields.some(field => field.kind === 'json'); }
  isEditing(section: string, item: Record<string,unknown> | null): boolean {
    return this.editor?.section === section && this.editor.id === (item ? String(item['id']) : null);
  }
  private currentStatus(): string {
    if (this.artwork.status === 'available') return 'DISPONIBILE';
    if (this.artwork.status === 'reserved') return 'RISERVATA';
    if (this.artwork.status === 'sold') return 'VENDUTA';
    const current = this.details.local_status ?? this.details.source_status;
    return current && STATUS[current] ? current : 'ARCHIVIATA';
  }
  startEdit(section: string, item: Record<string,unknown> | null): void {
    if (this.editor || this.busy) return;
    const fields = FIELDS[section];
    if (!fields || (section !== 'opera' && (!item || item['id'] === undefined || item['id'] === null))) return;
    const source = section === 'opera' ? this.details.data.opera ?? {} : item!;
    const values: Record<string,string> = {};
    for (const field of fields) {
      const value = field.kind === 'status' ? this.currentStatus() : source[field.key];
      values[field.key] = value === null || value === undefined ? '' : field.kind === 'json' ? JSON.stringify(value,null,2) : String(value);
    }
    this.editor = { section, id:item ? String(item['id']) : null, fields, values, initial:{...values} };
    this.error=''; this.notice=''; this.editingChange.emit(true);
  }
  cancelEdit(): void { this.editor=null; this.error=''; this.editingChange.emit(false); }
  async save(): Promise<void> {
    const editor = this.editor;
    if (!editor || this.busy) return;
    const patch: Record<string,unknown> = {};
    try {
      for (const field of editor.fields) {
        const value = editor.values[field.key] ?? '';
        if (value === editor.initial[field.key]) continue;
        if (field.kind === 'json') {
          if (!value.trim()) patch[field.key]=null;
          else { const parsed: unknown = JSON.parse(value); if (parsed !== null && (typeof parsed !== 'object')) throw new Error(this.tr('I dettagli strutturati devono essere un oggetto o un elenco JSON.')); patch[field.key]=parsed; }
        } else if (field.kind === 'boolean') patch[field.key]=value === '' ? null : value === 'true';
        else if (field.kind === 'number') { const parsed=Number(value); if (value !== '' && !Number.isFinite(parsed)) throw new Error(this.tr('Numero non valido')); patch[field.key]=value === '' ? null : parsed; }
        else patch[field.key]=value === '' ? null : value;
      }
      if (!Object.keys(patch).length) { this.cancelEdit(); return; }
      this.busy=true; this.error='';
      const result=await api.saveImportedArtworkDetails(this.artwork.id,{ expected_revision:this.details.revision,section:editor.section,item_id:editor.id,patch });
      this.updated.emit(result); this.editor=null; this.editingChange.emit(false); this.notice=this.tr('Modifiche salvate');
      this.history=await api.importedArtworkHistory(this.artwork.id);
    } catch (e) { this.error = e instanceof Error ? e.message : String(e); }
    finally { this.busy=false; }
  }
  async historyToggled(event: Event): Promise<void> {
    if (!(event.target instanceof HTMLDetailsElement) || !event.target.open) return;
    try { this.history=await api.importedArtworkHistory(this.artwork.id); }
    catch (e) { this.error=e instanceof Error ? e.message : String(e); }
  }
  async restore(version: ImportedArtworkRevision): Promise<void> {
    if (this.busy || this.editor || !(await confirmed(this.tr('Ripristinare questa versione dei dati importati, incluso lo stato? I dati attuali saranno conservati nella cronologia.')))) return;
    try {
      this.busy=true; this.error='';
      const result=await api.restoreImportedArtworkRevision(this.artwork.id,version.id,this.details.revision);
      this.updated.emit(result); this.notice=this.tr('Versione ripristinata');
      this.history=await api.importedArtworkHistory(this.artwork.id);
    } catch (e) { this.error=e instanceof Error ? e.message : String(e); }
    finally { this.busy=false; }
  }
}
