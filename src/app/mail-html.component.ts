import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { mailHtmlDocument } from './mail-html';
import type { MailInlineImage } from './models';

@Component({
  selector: 'rp-mail-html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <iframe #reader sandbox="allow-same-origin" referrerpolicy="no-referrer"
      [attr.title]="title" [srcdoc]="document" (load)="attachReader(reader)"></iframe>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    iframe { display: block; box-sizing: border-box; width: 100%; height: 360px; border: 1px solid #e6e8df; border-radius: 9px; background: white; }
  `,
})
export class MailHtmlComponent implements OnChanges {
  @Input({ required: true }) html = '';
  @Input() inlineImages: readonly MailInlineImage[] = [];
  @Input({ required: true }) title = '';
  @Output() link = new EventEmitter<string>();
  document: SafeHtml | null = null;

  constructor(private readonly sanitizer: DomSanitizer) {}

  ngOnChanges(): void {
    // Keep the document's CSP and mail styles after the inert markup pass. The iframe denies scripts,
    // form submission and top-level navigation, including when a message supplies its own styles.
    this.document = this.sanitizer.bypassSecurityTrustHtml(mailHtmlDocument(this.html, this.inlineImages));
  }

  attachReader(frame: HTMLIFrameElement): void {
    const doc = frame.contentDocument;
    if (!doc?.body || doc.URL !== 'about:srcdoc') return;
    const height = doc.body.scrollHeight;
    if (height) frame.style.height = Math.min(780, Math.max(100, height + 4)) + 'px';
    doc.addEventListener('click', event => {
      const target = (event.target as Element | null)?.closest?.('a[data-mail-link]');
      const url = target?.getAttribute('data-mail-link');
      if (url) {
        event.preventDefault();
        this.link.emit(url);
      }
    });
  }
}
