/** Display only a plain host name. It never determines the preview endpoint. */
export function shopHeading(domain: unknown): string {
  const fallback = 'Il mio negozio';
  if (typeof domain !== 'string' || domain.length > 253) return fallback;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    ? domain : fallback;
}

/** Menu state is ephemeral. Only the native owner check can grant access. */
export class StudioShopAccess {
  private request = 0;
  private grantedRevision: number | null = null;
  private disposed = false;
  private readonly verify: () => Promise<unknown>;
  private readonly apply: (visible: boolean) => void;

  constructor(verify: () => Promise<unknown>, apply: (visible: boolean) => void) {
    this.verify = verify;
    this.apply = apply;
  }

  hide() {
    this.request++;
    if (this.grantedRevision !== null) {
      this.grantedRevision = null;
      this.apply(false);
    }
  }

  async refresh(revision: number, signedIn: boolean) {
    if (this.disposed) return;
    if (!signedIn || this.grantedRevision !== revision) this.hide();
    if (!signedIn) return;
    const pending = ++this.request;
    let allowed = false;
    try { allowed = await this.verify() === true; } catch { /* No private module or no current grant. */ }
    if (this.disposed || pending !== this.request) return;
    if (!allowed) this.hide();
    else if (this.grantedRevision !== revision) {
      this.grantedRevision = revision;
      this.apply(true);
    }
  }

  destroy() {
    this.disposed = true;
    this.request++;
    this.grantedRevision = null;
  }
}
