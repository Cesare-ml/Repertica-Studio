import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

type Report = { added: number; updated: number; unchanged: number; failed: number; conflicts: number; incomplete: boolean };
type Progress = { done: number; total: number };

@Component({
  selector: 'app-studio-download', standalone: true, imports: [CommonModule, FormsModule],
  template: `
    <button type="button" class="button" [disabled]="disabled" (click)="open()">{{ tr('Scarica da Studio Online','Download from Studio Online') }}</button>
    <dialog #panel aria-labelledby="sync-title" (cancel)="cancel($event)">
      <h2 id="sync-title">{{ tr('Scarica le tue opere','Download your artworks') }}</h2>
      <p>{{ tr('Accedi al tuo archivio Studio Online per scaricare opere e copertine su questo computer. Le modifiche locali vengono conservate.','Sign in to your Studio Online archive to download artworks and covers to this computer. Your local edits are preserved.') }}</p>
      <form *ngIf="!report" (ngSubmit)="download()">
        <label>{{ tr('Email di Studio Online','Studio Online email') }}<input type="email" name="email" [(ngModel)]="email" required autocomplete="username" maxlength="254" [disabled]="busy"></label>
        <label>Password<input type="password" name="password" [(ngModel)]="password" required autocomplete="current-password" maxlength="512" [disabled]="busy"></label>
        <button type="submit" class="primary" [disabled]="busy || !email.trim() || !password">{{ busy ? tr('Download in corso…','Downloading…') : tr('Scarica nell’archivio','Download to archive') }}</button>
      </form>
      <p role="status" *ngIf="busy">{{ progress ? (progress.done + ' / ' + progress.total) : tr('Apro Studio Online…','Opening Studio Online…') }}</p>
      <p role="alert" *ngIf="error">{{ error }}</p>
      <div *ngIf="report as result" role="status">
        <p>{{ tr('Opere aggiunte','Artworks added') }} <strong>{{ result.added }}</strong> · {{ tr('Aggiornate','Updated') }} {{ result.updated }} · {{ tr('Già presenti','Already downloaded') }} {{ result.unchanged }}</p>
        <p *ngIf="result.conflicts">{{ result.conflicts }} {{ tr('opere conservate nella versione locale perché modificate o con un codice già presente.','artworks kept as local copies due to local edits or an existing archive code.') }}</p>
        <p *ngIf="result.failed || result.incomplete">{{ tr('Download parziale. Le opere salvate sono già in archivio. Riapri il download per riprendere.','Download partially completed. Saved works are already in your archive. Open the download again to resume.') }} <span *ngIf="result.failed">({{ result.failed }})</span></p>
      </div>
      <button type="button" class="secondary" [disabled]="busy" (click)="close()">{{ tr('Chiudi','Close') }}</button>
    </dialog>
  `,
  styles: [`
    :host { display:inline-flex; }
    button { font:inherit; font-weight:600; color:#263f3c; background:#fff; border:1px solid #c6cfca; border-radius:8px; padding:.63rem 1rem; cursor:pointer; }
    button:hover:enabled { background:#edf2ed; }
    button:disabled { opacity:.58; cursor:default; }
    button:focus-visible, input:focus-visible { outline:3px solid #397571; outline-offset:2px; }
    dialog { box-sizing:border-box; width:min(32rem,calc(100vw - 3rem)); border:1px solid #d5dad4; border-radius:14px; padding:1.75rem; background:#fff; color:#243c37; box-shadow:0 12px 50px #12232138; }
    dialog::backdrop { background:rgb(24 30 28 / .48); }
    h2 { font:normal 1.65rem Georgia,serif; margin:0 0 .65rem; }
    p { line-height:1.5; }
    form, label { display:grid; gap:.45rem; }
    form { gap:.9rem; margin:1.25rem 0; }
    input { box-sizing:border-box; width:100%; min-height:2.55rem; padding:.35rem .65rem; font:inherit; color:inherit; border:1px solid #aebcb6; border-radius:6px; }
    .primary { justify-self:start; background:#294641; color:#fff; border-color:#294641; }
    .primary:hover:enabled { background:#1b332f; }
    [role=alert] { color:#8d2a22; }
  `]
})
export class StudioDownloadComponent implements OnDestroy {
  @Input() language = 'it';
  @Input() disabled = false;
  @Output() downloaded = new EventEmitter<void>();
  @ViewChild('panel', { static:true }) panel!: ElementRef<HTMLDialogElement>;
  email = ''; password = ''; busy = false; error = ''; report: Report|null = null; progress: Progress|null = null;
  private unlisten?: UnlistenFn;
  private disposed = false;
  constructor(private readonly change: ChangeDetectorRef) {}
  tr(it: string, en: string) { return this.language === 'en' ? en : it; }
  open() { this.error=''; this.report=null; this.progress=null; this.password=''; this.panel.nativeElement.showModal(); }
  close() { if (!this.busy) { this.password=''; this.panel.nativeElement.close(); } }
  cancel(event: Event) { if (this.busy) event.preventDefault(); else this.password=''; }
  ngOnDestroy() { this.disposed=true; this.password=''; this.unlisten?.(); }
  async download() {
    if (this.busy || !this.email.trim() || !this.password) return;
    this.busy=true; this.error=''; this.progress=null;
    const password=this.password; this.password='';
    try {
      this.unlisten=await listen<Progress>('studio-download-progress',event=>{
        if (!this.disposed) { this.progress=event.payload; this.change.detectChanges(); }
      });
      if (this.disposed) return;
      this.report=await invoke<Report>('download_studio_artworks',{email:this.email.trim(),password});
      if (!this.disposed) this.downloaded.emit();
    } catch (reason) {
      const code=String(reason);
      this.error=code==='studio_sign_in' ? this.tr('Accesso non riuscito. Controlla le credenziali del tuo archivio Studio Online.','Sign-in failed. Check your Studio Online archive credentials.')
        : code==='studio_rate' ? this.tr('Sono già in corso alcuni accessi. Riprova tra poco.','Several sign-in attempts are already in progress. Try again shortly.')
        : this.tr('Download non completato. Verifica la connessione e riprova.','The download could not be completed. Check your connection and try again.');
    } finally { this.busy=false; this.unlisten?.(); this.unlisten=undefined; if(!this.disposed)this.change.detectChanges(); }
  }
}
