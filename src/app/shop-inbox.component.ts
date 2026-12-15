import { Component, Input } from '@angular/core';
import type { AppLanguage } from './i18n';
import type { Collector } from './models';
import type { OrderArtwork } from './shop-orders';
import type { SitePublisher } from './site-publisher';
import type { ShopLine } from './shop-orders';
import { shopInboxText, type ShopLabel } from './shop-inbox-text';
import { ShopReviewComponent } from './shop-review.component';
import { shopReviewText, type ReviewLabel } from './shop-review-text';

@Component({
  standalone: true,
  imports: [ShopReviewComponent],
  selector: 'rp-shop-inbox',
  template: `
    @if (publisher.origin) {
      <section aria-labelledby="orders-heading">
        <h4 id="orders-heading">{{ t('title') }}</h4>
        <p>{{ t('intro') }}</p>
        @let page = publisher.shop;
        @if (!page || !page.connected) {
          <p class="hint" id="order-key-hint">{{ t('hint') }}</p>
          <div class="actions">
            <label>{{ t('key') }}
              <input id="order-key" #ordersKey type="password" autocomplete="new-password"
                autocapitalize="none" spellcheck="false" aria-describedby="order-key-hint"
                [disabled]="disabled" (keydown.enter)="$event.preventDefault(); publisher.connectOrders(ordersKey)">
            </label>
            <button type="button" class="primary" id="order-connect" [disabled]="disabled"
              (click)="publisher.connectOrders(ordersKey)">{{ t('connect') }}</button>
          </div>
        } @else {
          <div class="actions">
            <button type="button" class="primary" id="order-refresh" [disabled]="disabled"
              (click)="publisher.refreshOrders()">{{ t(page.hasMore ? 'more' : 'refresh') }}</button>
            @if (!publisher.privateShop) {
              <button type="button" class="secondary" id="order-disconnect" [disabled]="disabled"
                (click)="publisher.disconnectOrders()">{{ t('disconnect') }}</button>
            }
          </div>
        }
        <div role="status">
          @if (publisher.shopBusy) {
            {{ t('busy') }}
          } @else if (page && page.connected) {
            @if (page.syncedAt) { <span>{{ t('synced') }} · {{ date(page.syncedAt) }}</span> }
            <span>{{ t('count') }} · {{ page.events.length }}</span>
          }
        </div>
        @if (publisher.shopError; as error) {
          <p class="notice" role="alert">{{ errorMessage(error) }}</p>
        }
        @if (page && page.connected) {
          @if (page.reviews?.totals; as totals) {
            @if (totals.orders) {
              <details class="journal">
                <summary>{{ r('journal') }} · {{ totals.orders }} · {{ money(totals.net) }}</summary>
                <dl>
                  <dt>{{ r('orders') }}</dt><dd>{{ totals.orders }}</dd>
                  <dt>{{ r('originals') }}</dt><dd>{{ totals.originals }}</dd>
                  <dt>{{ r('prints') }}</dt><dd>{{ totals.prints }}</dd>
                  <dt>{{ r('objects') }}</dt><dd>{{ totals.objects }}</dd>
                  <dt>{{ t('subtotal') }}</dt><dd>{{ money(totals.subtotal) }}</dd>
                  <dt>{{ r('shipping') }}</dt><dd>{{ money(totals.shipping) }}</dd>
                  @if(totals.vatCents){<dt>IVA inclusa</dt><dd>{{money(totals.vatCents)}}</dd>}
                  <dt>{{ r('gross') }}</dt><dd>{{ money(totals.total) }}</dd>
                  <dt>{{ r('postage') }}</dt><dd>{{ money(totals.postage) }}</dd>
                  <dt>{{ r('fee') }}</dt><dd>{{ money(totals.fees) }}</dd>
                  <dt><strong>{{ r('net') }}</strong></dt><dd><strong>{{ money(totals.net) }}</strong></dd>
                </dl>
              </details>
            }
          }
          @for (order of page.events; track order.orderId; let first = $first) {
            @let open = expanded === undefined ? first : expanded === order.orderId;
            <article [attr.data-order]="order.orderId">
              <button type="button" class="summary" [attr.aria-controls]="'lines-'+order.orderId"
                [attr.aria-expanded]="open" (click)="expanded = open ? null : order.orderId">
                <span><strong>{{ t('order') }} · {{ order.orderId.slice(0,8) }}</strong>
                  <small>{{ date(order.createdAt) }}</small>
                </span>
                <span class="amount">{{ money(order.total) }}</span>
                <span aria-hidden="true">{{ open ? '−' : '+' }}</span>
              </button>
              <div class="items" [hidden]="!open" [id]="'lines-'+order.orderId">
                @if (open) {
                  <small>{{ order.reference }}</small>
                  @for (line of order.lines; track line.sku) {
                    @let match = publisher.orderArtwork(line,artworks);
                    <div class="line" [attr.data-link]="match.state">
                      <div class="between">
                        <strong>{{ t(line.kind) }} · {{ line.sku }}</strong>
                        @if (line.unitPrices; as prices) {
                          <span class="amount">@for (cents of prices;track $index) {
                            <span>№ {{ line.numbers[$index] }} · {{ money(cents) }} </span>
                          }</span>
                        } @else { <span class="amount">{{ line.qty }} × {{ money(line.unit) }}</span> }
                      </div>
                      @if (match.title) {
                        <div>@if (line.kind === 'print') { {{ t('source') }} · }{{ match.title }}</div>
                      }
                      @if (match.state === 'changed' || match.state === 'unlinked' || match.state === 'unavailable') {
                        <p class="notice">{{ t(match.state) }}</p>
                      }
                      @if (line.kind === 'print') {
                        <div class="serials">{{ t('copies') }} · {{ serials(line) }}</div>
                        <small>{{ t('printHint') }}</small>
                      }
                    </div>
                  }
                  <dl>
                    <dt>{{ t('subtotal') }}</dt><dd>{{ money(order.subtotal) }}</dd>
                    <dt>{{ t('shipping') }}</dt><dd>{{ money(order.shipping) }}</dd>
                    @if(order.vatCents!=null){<dt>IVA inclusa</dt><dd>{{money(order.vatCents!)}}</dd>}
                    <dt><strong>{{ t('total') }}</strong></dt><dd><strong>{{ money(order.total) }}</strong></dd>
                  </dl>
                  @if (page.reviews; as journal) {
                    <rp-shop-review [publisher]="publisher" [order]="order" [journal]="journal"
                      [collectors]="collectors" [artworks]="artworks" [language]="language"
                      (started)="expanded=order.orderId" />
                  }
                }
              </div>
            </article>
          } @empty {
            @if (!publisher.shopBusy && !publisher.shopError) { <p>{{ t('empty') }}</p> }
          }
          @if (page.before || page.hasOlder) {
            <div class="actions">
              <button type="button" class="secondary" id="order-latest" [disabled]="disabled || !page.before"
                (click)="pageTo(0)">{{ t('latest') }}</button>
              <button type="button" class="secondary" id="order-older" [disabled]="disabled || !page.hasOlder || !page.events.length"
                (click)="pageTo(page.events[page.events.length - 1].seq)">{{ t('older') }}</button>
            </div>
          }
        }
      </section>
    }`,
  styles: [`
    :host { display:block; min-width:0 }
    section { border-top:1px solid #d8dfdb; margin-top:18px; padding-top:16px; overflow-wrap:anywhere;
      font-size:13px; line-height:1.55; font-variant-numeric:tabular-nums }
    h4 { font-size:15px; margin:0 0 4px }
    p, .hint { margin:4px 0 8px }
    .actions, .between, .summary, [role=status] { display:flex; gap:8px 14px; align-items:center; flex-wrap:wrap }
    .actions { align-items:end; margin-top:10px }
    label { display:grid; gap:4px; flex:1 1 190px; min-width:0; font-weight:500 }
    input { width:100%; box-sizing:border-box; min-width:0; padding:8px; border-radius:7px; border:1px solid #aebfb7 }
    button:focus-visible, input:focus-visible { outline:2px solid #286050; outline-offset:2px }
    .summary { width:100%; border-radius:9px; padding:12px 14px; text-align:left; color:#243f34; cursor:pointer; background:#f4f7f5; border:0 }
    .summary:hover { background:#edf3ed }
    .summary span:first-child { flex:1 1 130px }
    .amount { white-space:nowrap }
    article { margin:10px 0; background:white; border-radius:9px; border:1px solid #d8dfdb; color:#243f34 }
    [role=status]:not(:empty) { margin:12px 0 }
    small, [role=status] { font-size:12px; color:#546860 }
    small { display:block }
    .items { padding:12px 14px }
    .line { padding:9px 0; border-bottom:1px solid #e6ebe8 }
    .between { justify-content:space-between }
    .serials { margin:4px 0; font-weight:600 }
    .notice { margin:6px 0; padding:6px 10px; color:#763d14; background:#fff4e5; border-left:3px solid #b0622c }
    dl { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 10px; margin:12px 0 0 }
    dd { margin:0; text-align:right }
    .journal { border:1px solid #c6d7cb; border-radius:9px; background:#f4f8f4; padding:10px 14px }
    .journal dl { grid-template-columns:minmax(0,1fr) minmax(0,max-content) }
    summary { cursor:pointer; font-weight:650 }
    summary:focus-visible { outline:2px solid #286050; outline-offset:2px }
  `]
})
export class ShopInboxComponent {
  @Input({required:true}) publisher!: SitePublisher;
  @Input({required:true}) artworks!: OrderArtwork[];
  @Input() collectors: Collector[] = [];
  @Input({required:true}) language!: AppLanguage;

  expanded: string | null | undefined;
  private readonly prices = new Map<AppLanguage, Intl.NumberFormat>();
  private readonly dates = new Map<AppLanguage, Intl.DateTimeFormat>();

  get disabled(): boolean { return this.publisher.busy || this.publisher.shopBusy; }
  t(key: ShopLabel): string { return shopInboxText(key,this.language); }
  r(key: ReviewLabel): string { return shopReviewText(key,this.language); }
  errorMessage(code: string): string {
    switch (code) {
      case 'shop_key': case 'shop_invalid': case 'shop_conflict':
      case 'network_unavailable': case 'storage_unavailable': return this.t(code);
      default: return this.t('shop_failed');
    }
  }
  money(cents: number): string {
    const format = this.prices.get(this.language) ??
      new Intl.NumberFormat(this.language, {style:'currency',currency:'EUR'});
    this.prices.set(this.language,format);
    return format.format(cents / 100);
  }
  date(ms: number): string {
    const format = this.dates.get(this.language) ??
      new Intl.DateTimeFormat(this.language, {dateStyle:'medium',timeStyle:'short'});
    this.dates.set(this.language,format);
    return format.format(ms);
  }
  serials(line: ShopLine): string {
    return line.numbers.map(n => n + '/' + line.editionSize).join(', ');
  }
  pageTo(before: number): void {
    this.expanded = undefined;
    void this.publisher.orderPage(before);
  }
}
