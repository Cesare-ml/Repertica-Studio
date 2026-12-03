import { Injectable } from '@angular/core';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AuctionOnlineService } from './auction-online.service';
import type { AiApplyInput, AiArtwork, AiRun, AiServiceStatus, AiStartInput, AiState, AiUsage } from './ai-studio';

/** Native bridge of Repertica AI and the shared "may this account use it?" state. */
@Injectable({ providedIn: 'root' })
export class AiStudioService {
  state: AiState = 'loading';
  status: AiServiceStatus | null = null;
  private checking: Promise<void> | null = null;
  private checkedRevision = -1;
  private checkingRevision = -1;

  constructor(private readonly online: AuctionOnlineService) {}

  get ready(): boolean {
    return this.online.status.signedIn && this.checkedRevision === this.online.sessionRevision && this.state === 'ready' && this.status?.enabled === true;
  }

  /** Asks the service whether this account may use the AI features. Concurrent callers share one request. */
  refresh(): Promise<void> {
    const revision = this.online.sessionRevision;
    if (!this.online.status.signedIn) {
      this.state = 'signed_out'; this.status = null; this.checkedRevision = -1;
      return Promise.resolve();
    }
    if (this.checking && this.checkingRevision === revision) return this.checking;
    this.checkingRevision = revision;
    const pending = this.check(revision).finally(() => { if (this.checking === pending) this.checking = null; });
    this.checking = pending;
    return pending;
  }

  private async check(revision: number): Promise<void> {
    const current = () => this.online.status.signedIn && revision === this.online.sessionRevision;
    if (!isTauri()) { this.state = 'unavailable'; this.status = null; return; }
    try {
      const reply = await invoke<{ state: AiState; status: AiServiceStatus | null }>('ai_status');
      if (!current()) return;
      this.status = reply.status;
      this.state = reply.state;
      this.checkedRevision = revision;
    } catch {
      if (!current()) return;
      this.status = null;
      this.state = 'unavailable';
      this.checkedRevision = -1;
    }
  }

  /** The same Repertica sign-in as Auctions. */
  async signIn(): Promise<void> {
    try { await this.online.signIn(); }
    catch (error) {
      // Signing in may have worked even if Auctions could not be read afterwards: the AI state decides.
      await this.refresh();
      if (this.state === 'signed_out') throw error;
      return;
    }
    await this.refresh();
  }

  usage(): Promise<AiUsage> { return invoke('ai_usage'); }
  artwork(artworkId: string): Promise<AiArtwork> { return invoke('ai_artwork', { artworkId }); }
  start(input: AiStartInput): Promise<AiRun> { return invoke('ai_start', { input }); }
  poll(runId: string): Promise<AiRun> { return invoke('ai_refresh', { runId }); }
  apply(runId: string, input: AiApplyInput): Promise<AiRun> { return invoke('ai_apply', { runId, input }); }
  discard(runId: string): Promise<AiRun> { return invoke('ai_discard', { runId }); }
  saveText(artworkId: string, language: string, subtitle: string | null, poeticText: string | null): Promise<void> {
    return invoke('ai_save_text', { artworkId, language, subtitle, poeticText });
  }
  exportAnalysis(runId: string, destination: string): Promise<void> { return invoke('ai_export_analysis', { runId, destination }); }
}
