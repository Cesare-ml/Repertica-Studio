import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { Subject } from 'rxjs';
import { AuctionOnlineService } from './auction-online.service';

export type ArchiveReview = { onlineId: number; localTitle: string; onlineTitle: string };
export type ArchiveState = {
  receive: boolean | null;
  linkedIds: string[];
  reviews: ArchiveReview[];
  changed: number;
  issue: string | null;
};

@Injectable({ providedIn: 'root' })
export class StudioArchiveService {
  readonly changes = new Subject<boolean>();
  ready = false;
  receive: boolean | null = null;
  linked = new Set<string>();
  reviews: ArchiveReview[] = [];
  checking = false;
  saving = false;
  issue = '';
  private lastCheck = 0;
  private pendingCheck = false;

  constructor(private readonly account: AuctionOnlineService) {}

  async initialize(): Promise<void> {
    try {
      this.receive = await invoke<boolean | null>('archive_receive_preference');
      this.ready = true;
    } catch (error) {
      this.issue = String(error);
    }
    this.changes.next(false);
    void this.check(true);
  }

  async configure(receive: boolean): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.changes.next(false);
    try {
      await invoke('archive_set_receive', { receive });
      this.receive = receive;
      this.issue = '';
      if (!receive) this.clearOnlineState();
      else void this.check(true);
    } catch (error) {
      this.issue = String(error);
    } finally {
      this.saving = false;
      this.changes.next(false);
    }
  }

  private clearOnlineState(): void {
    this.linked.clear();
    this.reviews = [];
    this.lastCheck = 0;
  }

  async check(immediate = false): Promise<void> {
    if (this.ready && this.receive === null && this.account.status.signedIn) {
      await this.configure(true);
      return;
    }
    if (!this.ready || !this.receive || !this.account.status.signedIn) {
      const hadOnlineState = this.linked.size || this.reviews.length;
      this.clearOnlineState();
      if (hadOnlineState) this.changes.next(false);
      return;
    }
    if (this.checking) {
      this.pendingCheck ||= immediate;
      return;
    }
    if (!immediate && Date.now() - this.lastCheck < 55_000) return;
    const revision = this.account.sessionRevision;
    this.checking = true;
    this.lastCheck = Date.now();
    this.changes.next(false);
    try {
      const state = await invoke<ArchiveState>('archive_receive_online');
      if (this.account.sessionRevision === revision && this.receive) this.accept(state);
      else if (state.changed) this.changes.next(true);
    } catch (error) {
      if (this.account.sessionRevision === revision && this.receive) this.issue = String(error);
    } finally {
      this.checking = false;
      this.changes.next(false);
      if (this.pendingCheck) {
        this.pendingCheck = false;
        void this.check(true);
      }
    }
  }

  accept(state: ArchiveState): void {
    if (this.receive && this.account.status.signedIn) {
      this.linked = new Set(state.linkedIds);
      this.reviews = state.reviews;
      this.issue = state.issue ?? '';
    }
    this.changes.next(state.changed > 0);
  }
}
