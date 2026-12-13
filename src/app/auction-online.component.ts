import { AuctionGallerySelectorComponent, type GalleryChoice } from './auction-gallery-selector.component';
import { archiveGalleryEditBody, galleryEditBody, requireGallerySession, type PublishedGallery, type GallerySession } from './auction-published-gallery';
import { publicAuctionTitleEn } from './auction-preview';
import { CommonModule } from '@angular/common';
import { Component, ElementRef, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Subscription } from 'rxjs';
import { invoke } from '@tauri-apps/api/core';
import { AuctionHistoryComponent, type HistoricAuction } from './auction-history.component';
import { CANCEL_REASONS, leadingConsistency, type AuctionBid, type AuctionParticipant, type AuctionState, type AuctionSummary,
  type AuctionTermsView, type CancelReason, type EmailPolicy, type PaymentView, type ArtistProfile } from './auction-contract';
import { winnerMailDraft, type WinnerMailDraft } from './auction-winner-mail';
import { AuctionOnlineService } from './auction-online.service';
import type { ProfileFields } from './auction-manager';
import { auctionPublicLinks, automaticAuctionLink, PUBLIC_AUCTIONS_ORIGIN } from './auction-public-links';
import type { BidSnapshot } from './auction-bid-snapshot';
import { confirmed } from './confirm-dialog';
import type { Operation } from './auction-operations';
import { isAccountBoundChange } from './auction-change-journal';
import { newIdempotencyKey } from './auction-publications';
import { centsToEuro, euroToCents, localInputToUtc, utcToLocalInput } from './auction-drafts';
import type { AppLanguage } from './i18n';
import { translate } from './i18n';
import { api } from './api';
import { auctionGalleryFingerprint, auctionGallerySelection, auctionImageDigest } from './auction-gallery';
import { artworkReferenceRequest, referenceReviewIsCurrent } from './auction-artwork-reference';
import { canDeclareFictionalTest, fictionalTestRequest } from './auction-fictional-test';
import type { Artwork } from './models';
import { formatAuctionAmount, type AuctionCurrency } from './auction-currency';
import { deliveryEditBody, deliveryTerms, newDeliveryDraft, parseDeliverySnapshot, PAYMENT_METHODS, SHIPPING_REGIONS, type DeliveryDraft, type PaymentMethod } from './auction-public-details';
import { newAuctionTranslations, PUBLIC_AUCTION_LANGUAGES, translationEditBody, type PublicAuctionLanguage, type PublicTextDraft } from './auction-translations';
import type { AnalyticsDays, AuctionAnalytics } from './auction-analytics';
import type { TelegramLink, TelegramStatus } from './auction-telegram';
import { onlineAccountTakenText } from './auction-native';

const STATE_LABELS: Record<AuctionState, string> = {
  upcoming: 'In arrivo', live: 'In corso', ended: 'Terminata, in chiusura', awarded: 'Aggiudicata',
  not_awarded: 'Non aggiudicata', cancelled: 'Annullata', unknown: 'Stato sconosciuto',
};
const REASON_LABELS: Record<string, string> = {
  suspected_abuse: 'Sospetto abuso', obvious_test_or_troll: 'Offerta di prova o di disturbo',
  duplicate_or_technical_error: 'Doppione o errore tecnico', participant_request_confirmed: 'Ritirata su richiesta confermata dell’offerente',
  other_admin_reason: 'Altro motivo',
};
const ERROR_LABELS: Record<string, string> = {
  auctions_not_available: 'Il collegamento ad Auctions non è disponibile in questa versione.',
  browser_unavailable: 'Impossibile aprire il browser di sistema.',
  sign_in_in_progress: 'Un accesso è già in corso nel browser.',
  sign_in_cancelled: 'Accesso annullato.',
  sign_in_timeout: 'Tempo scaduto: l’accesso nel browser non è stato completato.',
  oauth_denied: 'Accesso negato nel browser.',
  oauth_exchange_failed: 'Accesso non completato: il servizio Repertica non ha confermato la sessione.',
  oauth_secure_storage_unavailable: 'Impossibile conservare la sessione nel portachiavi del sistema.',
  sign_in_required: 'Sessione scaduta: accedi di nuovo.',
  network_unavailable: 'Server non raggiungibile. Controlla la connessione e riprova.',
  service_unavailable: 'Servizio aste temporaneamente non disponibile.',
  invalid_response: 'Il server ha risposto in modo non valido: nulla è stato modificato qui.',
  offline: 'Sei offline: aste, offerte e annullamenti non sono aggiornabili.',
  invalid_reason: 'Scegli un motivo; la nota può avere al massimo 500 caratteri.',
  auction_cancelled: 'L’asta è stata annullata: le offerte non si possono più moderare.',
  block_unavailable: 'Impossibile bloccare l’email: il recapito dell’offerente non è disponibile. Annulla senza blocco.',
  auction_closed: 'L’asta è chiusa: il risultato ufficiale non può più essere modificato.',
  tenant_access_denied: 'Non sei autorizzato a gestire questo profilo o questa asta.',
  invalid_email: 'Indirizzo email non valido.',
  not_found: 'Il blocco non esiste più: aggiorna l’elenco.',
  invalid_request: 'Richiesta non valida.',
  stale_auction: 'L’asta è cambiata nel frattempo: aggiorna i dati e riprova.',
  bids_restrict_edit: 'Sono già state ricevute offerte: questa modifica non è consentita. Puoi comunque aggiungere fotografie.',
  invalid_schedule: 'Controlla apertura e chiusura: la chiusura deve essere futura e la durata non superiore a 7 giorni.',
  invalid_auction: 'Controlla gli importi indicati.',
  invalid_public_details: 'Controlla titolo e descrizione.',
  invalid_english_title: 'Il titolo inglese dell’opera deve contenere al massimo 160 caratteri di testo.',
  english_title_unavailable: 'Il server delle aste non supporta ancora il titolo in inglese.',
  beta_capacity_reached: 'Il nuovo intervallo supera la capacità disponibile del servizio.',
  change_pending: 'Prima verifica la richiesta precedente in sospeso.',
  change_unconfirmed: 'Il server non ha ancora confermato lo stato aggiornato: riprova la richiesta in sospeso.',
  tenant_changed: 'Seleziona il profilo usato per la richiesta in sospeso.',
  review_changed: 'Le fotografie o i dati sono cambiati: rivedi prima di pubblicare.',
  gallery_capacity_reached: 'Puoi pubblicare al massimo 20 fotografie aggiuntive per asta.',
  account_binding_unavailable: 'Questa vecchia richiesta è conservata, ma non identifica l’account originario. Verifica prima l’asta online.',
  account_binding_mismatch: 'Accedi con l’account che ha avviato la modifica: la richiesta rimane conservata.',
  legacy_gallery_requires_reconciliation: 'Per questa asta precedente, le immagini non possono ancora essere modificate: serve prima verificare la pubblicazione originale.',
  linked_media_gallery_unavailable: 'Per questa asta con immagini collegate a Studio Online la modifica non è ancora disponibile: devono essere rispettate le autorizzazioni delle immagini.',
  image_upload_failed: 'Caricamento della fotografia non riuscito: riprova.',
  image_not_found: 'La fotografia caricata è scaduta: riprova.',
  artwork_image_missing: 'Non trovo una fotografia dell’opera selezionata.',
  artwork_reference_already_bound: 'Questa asta è già collegata a un’opera. Aggiorna i dati.',
  artwork_auction_overlap: 'Questa opera ha già un’asta programmata o in corso nello stesso periodo.',
  artwork_mapping_ambiguous: 'Questa opera è collegata a più schede Online. Verifica i collegamenti prima di continuare.',
  artwork_not_found: 'L’opera non è più disponibile nell’archivio collegato.',
  archive_unavailable: 'Impossibile verificare l’opera nell’archivio. Riprova.',
  auction_not_active: 'L’asta non è più attiva: aggiorna i dati.',
  test_auction_not_authorized: 'Il tuo account non è abilitato alle aste di prova.',
  test_auction_unavailable: 'Questa asta di prova non è disponibile per il tuo account. Aggiorna i dati.',
  storage_unavailable: 'Impossibile salvare la richiesta per un eventuale tentativo successivo.',
  payment_not_due: 'Il termine di pagamento non è ancora scaduto.',
  payment_already_recorded: 'Il pagamento è già stato registrato.',
  no_winner: 'L’asta non ha un vincitore.',
  payment_unavailable: 'Questa asta non ha un termine di pagamento.',
  not_a_test_auction: 'Si possono eliminare solo le aste di prova.',
  invalid_profile: 'Controlla i campi della pagina: lunghezze, biografie da 10 caratteri e link https.',
  invalid_payment: 'Richiesta non valida.',
  invalid_video: 'Inserisci un link valido a un video YouTube.',
  video_change_uncertain: 'Non è stato possibile confermare il video. Aggiorna l’asta e controlla il risultato prima di riprovare.',
  invalid_delivery: 'Controlla Paesi, stima di spedizione, recapito pubblico e metodi di pagamento.',
  stale_delivery: 'La spedizione è stata modificata online. Copia le tue modifiche, aggiorna e riprova.',
  stale_artwork_text: 'Le traduzioni sono state modificate online. Copia le tue modifiche, aggiorna e riprova.',
  auction_not_closed: 'La visibilità si può modificare dopo la chiusura dell’asta.',
  invalid_translations: 'Controlla i testi tradotti: titolo e descrizione non devono contenere caratteri non validi.',
  telegram_link_unavailable: 'Il collegamento Telegram è scaduto o è cambiato. Aggiorna lo stato e riprova.',
  invalid_telegram_link: 'Il collegamento Telegram ricevuto non è valido.',
  profile_change_unconfirmed: 'Il salvataggio della pagina non è confermato. Copia eventuali modifiche e ricarica i dati prima di riprovare.',
  award_changed: 'Il vincitore è cambiato: aggiorna i dati dell’asta e riprova.',
};
/** Public address of the auction pages (the service the Desktop is connected to). */
interface EditingAuction {
  original: AuctionSummary; title:string; description:string; startsLocal:string; endsLocal:string;
  originalStartsLocal:string; originalEndsLocal:string; starting:string; increment:string; reserve:string;
  hasBids:boolean; hasStarted:boolean;
  isClosed:boolean;
}
interface StudioAuction {
  id:string;artwork_id:string|null;artwork_title:string|null;artwork_code:string|null;title:string;
  source_status:string;observed_status:string|null;observed_at:string|null;remote_id:string|null;observed_current_cents:number|null;
  starts_at:string|null;ends_at:string|null;starting_cents:number;increment_cents:number;reserve_cents:number|null;
  shipping_cents:number;internal_notes:string|null;bid_count:number;participant_count:number;
}
interface ArtistPageForm {
  tagline:string; city:string; bioIt:string; bioEn:string; bioEs:string; bioFr:string; bioOriginal:string;
  bioLanguage:string; taglineLanguage:string; taglineIt:string; taglineEn:string; taglineEs:string; taglineFr:string;
  emailLanguage:string; videoUrl:string; links:{label:string;url:string}[];
}

/** Signed-in management of the artist's auctions (MVP 2). Shown only when the native connection is available. */
@Component({
  selector: 'rp-auction-online',
  standalone: true,
  imports: [CommonModule, FormsModule, AuctionHistoryComponent, AuctionGallerySelectorComponent],
  template: `
<section class="online" [attr.aria-labelledby]="selected ? 'auction-detail-title' : 'online-title'" [attr.aria-busy]="busy">
  <div class="online-row online-header" [hidden]="!!selected">
    <div>
      <h3 id="online-title" #registerHeading tabindex="-1">{{ tr('Registro aste') }}</h3>
      <span class="online-badge" *ngIf="online.status.development">{{ tr('Servizi locali di prova') }}</span>
    </div>
    <div class="online-actions" *ngIf="online.status.signedIn">
      <label *ngIf="online.tenants.length > 1" class="online-profile">{{ tr('Profilo artista') }}
        <select [ngModel]="online.tenantId" (ngModelChange)="pickTenant($event)">
          <option *ngFor="let t of online.tenants" [value]="t.id">{{ t.name }}</option>
        </select></label>
      <span *ngIf="online.tenants.length === 1" class="online-profile">{{ online.tenants[0].name }}</span>
      <button type="button" (click)="reload()" [disabled]="busy">{{ tr('Aggiorna dal server') }}</button>
      <button type="button" class="link" (click)="signOut()">{{ tr('Esci') }}</button>
    </div>
  </div>

  <div class="online-alert" role="alert" *ngIf="error">{{ error }}</div>
  <p class="online-status" [class.has-notice]="notice" role="status" aria-live="polite">{{ notice }}</p>
  <div class="online-note" *ngIf="online.status.signedIn && online.pendingChange">
    <p>{{ tr('Una modifica o chiusura è in attesa di conferma. Riprova: verrà inviata la stessa richiesta.') }}</p>
    <p *ngIf="online.pendingChange.kind === 'fictional-test'">{{ tr('L’esito non è ancora verificato: usa l’account e il profilo originali per riprovare. Se il permesso per le prove è stato revocato, chiedi al gestore di ripristinarlo. La richiesta rimane conservata.') }}</p>
    <p *ngIf="isUnboundGalleryChange()">{{ tr('Questa vecchia richiesta non identifica l’account originario. Controlla prima online se la modifica è stata applicata.') }}</p>
    <button type="button" (click)="retryPendingChange()" [disabled]="busy || online.pendingChange.tenantId !== online.tenantId || isUnboundGalleryChange()">{{ tr('Verifica e riprova') }}</button>
    <button type="button" *ngIf="isUnboundGalleryChange()" (click)="discardUnboundGalleryChange()" [disabled]="busy">{{ tr('Rimuovi richiesta locale') }}</button>
  </div>

  <div class="online-register" [hidden]="!!selected">
  <div *ngIf="!online.status.signedIn" class="online-signin">
    <span class="online-signin-icon" aria-hidden="true"></span>
    <div class="online-signin-copy">
      <h4>{{ tr(online.status.available ? 'Aste pubblicate' : 'Non collegato ad Auctions') }}</h4>
      <p *ngIf="online.status.available">{{ tr('Accedi per gestire le pubblicazioni e consultare le offerte.') }}</p>
      <p *ngIf="!online.status.available">{{ tr('Puoi continuare a lavorare sulle bozze locali.') }}</p>
    </div>
    <button type="button" class="primary" *ngIf="online.status.available" (click)="signIn()" [disabled]="online.status.signingIn">{{ tr('Accedi con Repertica') }}</button>
    <ng-container *ngIf="online.status.signingIn">
      <p class="online-muted">{{ tr('Completa l’accesso nella finestra del browser, poi torna qui.') }}</p>
      <button type="button" class="link" (click)="signOut()">{{ tr('Annulla l’accesso') }}</button>
    </ng-container>
  </div>

  <div class="online-note" *ngIf="!online.status.signedIn && online.cache as cached">
    <strong>{{ tr('Ultima copia delle aste online') }}</strong>
    <p>{{ tr('Dati non aggiornati: accedi per verificare lo stato attuale.') }} {{ tr('Ultimo aggiornamento') }}: {{ when(cached.checkedAt, 'short') }}</p>
    <div *ngIf="savedBids as saved"><p>{{ tr('Ultima verifica delle offerte') }}: {{ when(saved.checkedAt,'short') }}</p>
      <p *ngIf="!saved.bids.length">{{ tr('Nessuna offerta salvata per questa asta.') }}</p>
      <div class="table-scroll" *ngIf="saved.bids.length"><table class="online-table"><thead><tr><th>{{ tr('Partecipante') }}</th><th>{{ tr('Importo') }}</th><th>{{ tr('Data') }}</th><th>{{ tr('Stato') }}</th></tr></thead>
        <tbody><tr *ngFor="let bid of saved.bids"><td>{{ bid.bidderLabel }}<span *ngIf="bid.bidderName"> · {{ bid.bidderName }}</span><span *ngIf="bid.bidderEmail"> · {{ bid.bidderEmail }}</span></td>
          <td>{{ euro(bid.amount, savedBidsCurrency) }}</td><td>{{ when(bid.placedAt,'short') }}</td><td>{{ tr(bid.state === 'cancelled' ? 'Annullata' : (bid.isLeading ? 'Guida' : 'Valida')) }}
            <small *ngIf="bid.state === 'cancelled'">{{ when(bid.cancelledAt,'short') }} · {{ tr(reasonLabel(bid.cancelReason)) }}<span *ngIf="bid.cancelNote"> · {{ bid.cancelNote }}</span></small></td></tr></tbody></table></div>
    </div><p *ngIf="savedBidsError">{{ savedBidsError }}</p>
  </div>

  <div class="registry-tools" *ngIf="displayedAuctions.length || localAuctions.length">
    <label class="registry-search">{{ tr('Cerca per titolo') }}
      <input type="search" [(ngModel)]="registryQuery" [placeholder]="tr('Titolo dell’opera')">
    </label>
    <label class="registry-filter" *ngIf="displayedAuctions.length">{{ tr('Stato') }}
      <select [(ngModel)]="registryState">
        <option value="">{{ tr('Tutti gli stati') }}</option>
        <option *ngFor="let state of registryStates" [value]="state">{{ tr(stateLabel(state)) }}</option>
      </select>
    </label>
  </div>
  <p class="online-empty" *ngIf="(displayedAuctions.length || localAuctions.length) && !matchingAuctions.length && !matchingLocalAuctions.length">{{ tr('Nessuna asta corrisponde alla ricerca.') }}</p>
  <div class="table-scroll registry-table" *ngIf="matchingAuctions.length || matchingLocalAuctions.length">
  <table class="online-table">
    <caption class="sr-only">{{ tr('Aste del profilo selezionato') }}</caption>
    <thead><tr><th>{{ tr('Opera') }}</th><th>{{ tr('Stato') }}</th><th>{{ tr('Offerta guida') }}</th><th>{{ tr('Offerte') }}</th><th>{{ tr('Chiusura') }}</th><th><span class="sr-only">{{ tr('Azione') }}</span></th></tr></thead>
    <tbody>
      <tr *ngFor="let a of matchingAuctions">
        <th scope="row"><strong>{{ a.title }}</strong> <span class="od-test" *ngIf="a.test">{{ tr('Asta di prova') }}</span></th>
        <td><span class="od-status" [attr.data-state]="a.state">{{ tr(stateLabel(a.state)) }}</span></td>
        <td [class.amount]="a.currentAmount !== null">{{ a.currentAmount === null ? '—' : euro(a.currentAmount, a.currency) }}</td><td>{{ a.bidCount }}</td><td>{{ when(a.endsAt,'short') }}</td>
        <td><div class="online-actions table-actions">
          <button *ngIf="online.status.signedIn" type="button" class="manage" (click)="open(a)" [attr.aria-label]="tr('Gestisci') + ': ' + a.title">{{ tr('Gestisci') }} <span aria-hidden="true">→</span></button>
          <button *ngIf="!online.status.signedIn" type="button" (click)="openSavedBids(a)">{{ tr('Offerte salvate') }}</button>
          <ng-container *ngIf="historicFor(a.auctionId) as h"><button type="button" class="link" (click)="openHistoric(h)">{{ tr('Dettagli asta') }}</button> <button type="button" class="link" (click)="editHistoric(h)">{{ tr('Modifica dati locali') }}</button></ng-container>
        </div></td>
      </tr>
      <tr *ngFor="let h of matchingLocalAuctions">
        <th scope="row"><strong>{{ h.title }}</strong><small>{{ tr('Copia locale') }}</small></th>
        <td>{{ historicStatus(h) }}</td><td [class.amount]="h.observed_current_cents !== null">{{ h.observed_current_cents === null ? '—' : euro(h.observed_current_cents) }}</td><td>{{ h.bid_count }}</td><td>{{ h.ends_at ? when(h.ends_at,'short') : '—' }}</td>
        <td><div class="online-actions table-actions"><button type="button" (click)="openHistoric(h)">{{ tr('Dettagli asta') }}</button> <button type="button" class="link" (click)="editHistoric(h)">{{ tr('Modifica') }}</button></div></td>
      </tr>
    </tbody>
  </table>
  </div>
  <div class="online-edit" *ngIf="historicEditing as e">
    <h4>{{ tr('Modifica dati locali dell’asta') }}</h4>
    <p class="online-muted">{{ tr('Le modifiche riguardano solo questo archivio e non cambiano l’asta pubblicata.') }}</p>
    <label>{{ tr('Titolo pubblico') }}<input [(ngModel)]="e.title" maxlength="160"></label>
    <label>{{ tr('Stato nel Gestionale') }}<input [(ngModel)]="e.status" maxlength="80"></label>
    <label>{{ tr('Apertura') }}<input type="datetime-local" [(ngModel)]="e.startsLocal"></label>
    <label>{{ tr('Chiusura') }}<input type="datetime-local" [(ngModel)]="e.endsLocal"></label>
    <label>{{ tr('Base asta') }} (€)<input type="text" inputmode="decimal" [(ngModel)]="e.starting"></label>
    <label>{{ tr('Rilancio minimo') }} (€)<input type="text" inputmode="decimal" [(ngModel)]="e.increment"></label>
    <label>{{ tr('Prezzo di riserva') }} (€)<input type="text" inputmode="decimal" [(ngModel)]="e.reserve"></label>
    <label>{{ tr('Costi di spedizione') }} (€)<input type="text" inputmode="decimal" [(ngModel)]="e.shipping"></label>
    <label>{{ tr('Stato pagamento') }}<input [(ngModel)]="e.payment" maxlength="120"></label>
    <label>{{ tr('Contatto vincitore') }}<input [(ngModel)]="e.contact" maxlength="120"></label>
    <label>{{ tr('Note interne') }}<textarea [(ngModel)]="e.notes" rows="3"></textarea></label>
    <div class="online-actions"><button type="button" (click)="historicEditing=null">{{ tr('Annulla') }}</button><button type="button" (click)="saveHistoric()">{{ tr('Salva modifiche') }}</button></div>
  </div>
  <rp-auction-history [language]="language" [record]="historicDetail" (saveCorrection)="saveHistoricEntry($event)"></rp-auction-history>

    <p class="online-empty" *ngIf="online.status.signedIn && online.tenants.length === 0">{{ tr('Il tuo account non gestisce ancora profili artista abilitati alle aste.') }}</p>
    <p class="online-empty" *ngIf="online.status.signedIn && loaded && !auctions.length && !localAuctions.length && online.tenants.length">{{ tr('Nessuna asta pubblicata per questo profilo.') }}</p>
    <details class="od-page" *ngIf="online.canPublish" (toggle)="onTelegramToggle($event)">
      <summary>Telegram</summary>
      <p class="online-muted">{{ tr('Ricevi le nuove offerte nella tua chat privata e gestiscile da Telegram.') }}</p>
      <p *ngIf="telegramBusy">{{ tr('Caricamento…') }}</p><p class="online-alert" *ngIf="telegramError" role="alert">{{ telegramError }}</p>
      <ng-container *ngIf="telegramStatus as status">
        <p *ngIf="!status.available && !status.linked">{{ tr('Il collegamento Telegram non è ancora disponibile.') }}</p>
        <p *ngIf="status.linked">{{ tr(status.available ? 'Chat Telegram collegata.' : 'Chat Telegram collegata; gli invii sono temporaneamente sospesi.') }}</p>
        <ng-container *ngIf="status.pending as pending">
          <p>{{ tr('Chat da collegare') }}: {{ pending.chatLabel }}</p>
          <p>{{ tr('Codice di verifica') }}: <strong>{{ pending.verificationCode }}</strong></p>
          <p class="online-note">{{ tr('Conferma solo se vedi lo stesso codice nella tua chat privata con il bot.') }}</p>
          <button type="button" class="primary" (click)="confirmTelegram(pending.confirmationId)" [disabled]="telegramBusy">{{ tr('Conferma collegamento') }}</button>
        </ng-container>
        <ng-container *ngIf="!status.linked && !status.pending && telegramLink">
          <p class="online-note">{{ tr('Apri il bot, premi Avvia, poi torna qui e verifica il collegamento.') }}</p>
          <button type="button" class="primary" (click)="openTelegram()" [disabled]="telegramBusy">{{ tr('Apri Telegram') }}</button>
        </ng-container>
        <div class="online-actions">
          <button type="button" *ngIf="status.available && !status.linked && !status.pending && !telegramLink" (click)="startTelegram()" [disabled]="telegramBusy">{{ tr('Collega Telegram') }}</button>
          <button type="button" (click)="refreshTelegram()" [disabled]="telegramBusy">{{ tr('Verifica collegamento') }}</button>
          <button type="button" *ngIf="status.linked || status.pending || telegramLink" (click)="disconnectTelegram()" [disabled]="telegramBusy">{{ tr(status.linked ? 'Scollega Telegram' : 'Annulla collegamento') }}</button>
        </div>
      </ng-container>
      <button type="button" *ngIf="!telegramStatus && !telegramBusy" (click)="refreshTelegram()">{{ tr('Riprova') }}</button>
    </details>
    <details class="od-page" *ngIf="online.status.signedIn && online.tenants.length" (toggle)="onPageToggle($event)">
      <summary>{{ tr('La mia pagina artista') }}</summary>
      <p class="online-muted" *ngIf="pageLoading">{{ tr('Caricamento dal server…') }}</p>
      <p class="online-alert" role="alert" *ngIf="pageError">{{ pageError }}</p>
      <form *ngIf="pageForm" (ngSubmit)="savePage()" class="od-page-form">
        <p class="online-muted">{{ tr('Nome pubblico') }}: <strong>{{ pageName }}</strong> · {{ publicPageAddress }}</p>
        <p class="online-note" *ngIf="!pagePublished">{{ tr('La pagina non è ancora pubblica: puoi prepararla, la abilita il gestore.') }}</p>
        <label>{{ tr('Una riga su di te (3–120 caratteri)') }}<input type="text" name="pageTagline" maxlength="120" [(ngModel)]="pageForm.tagline"></label>
        <label>{{ tr('Città') }}<input type="text" name="pageCity" maxlength="80" [(ngModel)]="pageForm.city"></label>
        <ng-container *ngIf="pageLocalized">
          <label>{{ tr('Lingua originale della presentazione') }}<select name="pageTaglineLanguage" [(ngModel)]="pageForm.taglineLanguage">
            <option value="">{{ tr('Non specificata') }}</option><option *ngIf="pageForm.taglineLanguage && !isPublicLanguage(pageForm.taglineLanguage)" [value]="pageForm.taglineLanguage" disabled>{{ pageForm.taglineLanguage }}</option>
            <option *ngFor="let language of publicLanguages" [value]="language">{{ languageName(language) }}</option></select></label>
          <label>{{ tr('Biografia originale (10–2000 caratteri)') }}<textarea name="pageBioOriginal" rows="6" maxlength="2000" [(ngModel)]="pageForm.bioOriginal"></textarea></label>
          <label>{{ tr('Lingua originale della biografia') }}<select name="pageBioLanguage" [(ngModel)]="pageForm.bioLanguage">
            <option value="">{{ tr('Non specificata') }}</option><option *ngIf="pageForm.bioLanguage && !isPublicLanguage(pageForm.bioLanguage)" [value]="pageForm.bioLanguage" disabled>{{ pageForm.bioLanguage }}</option>
            <option *ngFor="let language of publicLanguages" [value]="language">{{ languageName(language) }}</option></select></label>
        </ng-container>
        <label>{{ tr('Biografia in italiano (10–2000 caratteri)') }}<textarea name="pageBioIt" rows="6" maxlength="2000" [(ngModel)]="pageForm.bioIt"></textarea></label>
        <label>{{ tr('Biografia in inglese (10–2000 caratteri)') }}<textarea name="pageBioEn" rows="6" maxlength="2000" [(ngModel)]="pageForm.bioEn"></textarea></label>
        <ng-container *ngIf="pageLocalized">
          <label>{{ tr('Biografia in spagnolo (10–2000 caratteri)') }}<textarea name="pageBioEs" rows="6" maxlength="2000" [(ngModel)]="pageForm.bioEs"></textarea></label>
          <label>{{ tr('Biografia in francese (10–2000 caratteri)') }}<textarea name="pageBioFr" rows="6" maxlength="2000" [(ngModel)]="pageForm.bioFr"></textarea></label>
          <label>{{ tr('Presentazione in italiano') }}<input name="pageTaglineIt" maxlength="120" [(ngModel)]="pageForm.taglineIt"></label>
          <label>{{ tr('Presentazione in inglese') }}<input name="pageTaglineEn" maxlength="120" [(ngModel)]="pageForm.taglineEn"></label>
          <label>{{ tr('Presentazione in spagnolo') }}<input name="pageTaglineEs" maxlength="120" [(ngModel)]="pageForm.taglineEs"></label>
          <label>{{ tr('Presentazione in francese') }}<input name="pageTaglineFr" maxlength="120" [(ngModel)]="pageForm.taglineFr"></label>
          <label>{{ tr('Lingua delle email per te') }}<select name="pageEmailLanguage" [(ngModel)]="pageForm.emailLanguage"><option value="">{{ tr('Usa la preferenza predefinita') }}</option>
            <option *ngFor="let language of publicLanguages" [value]="language">{{ languageName(language) }}</option></select></label>
          <label>{{ tr('Video di presentazione (YouTube, facoltativo)') }}<input name="pageVideoUrl" type="text" maxlength="300" [(ngModel)]="pageForm.videoUrl" placeholder="https://www.youtube.com/watch?v=…"></label>
          <p *ngIf="pagePendingReview.length" class="online-note">{{ tr('Alcune traduzioni attendono una verifica dopo la modifica del testo originale:') }} {{ pagePendingReview.join(', ') }}</p>
          <label class="online-check" *ngFor="let field of pagePendingReview"><input type="checkbox" [name]="'review-'+field" [ngModel]="pageReviewed.includes(field)" (ngModelChange)="toggleReviewed(field,$event)"> {{ tr('Ho verificato la traduzione') }}: {{ field }}</label>
        </ng-container>
        <fieldset class="od-links"><legend>{{ tr('Link (solo https, fino a 10)') }}</legend>
          <div class="od-link-row" *ngFor="let link of pageForm.links; let i = index">
            <input type="text" [name]="'pageLinkLabel' + i" maxlength="40" [placeholder]="tr('Nome (es. Sito)')" [(ngModel)]="link.label">
            <input type="url" [name]="'pageLinkUrl' + i" maxlength="300" placeholder="https://…" [(ngModel)]="link.url">
            <button type="button" class="link" (click)="removePageLink(i)">{{ tr('Togli') }}</button>
          </div>
          <button type="button" (click)="addPageLink()" [disabled]="pageForm.links.length >= 10">{{ tr('Aggiungi un link') }}</button>
        </fieldset>
        <p class="online-muted">{{ tr('Foto profilo e copertina si impostano dal sito, nell’area artista.') }}</p>
        <div class="online-actions"><button type="submit" class="primary" [disabled]="busy || pageRefreshRequired">{{ tr('Salva la pagina') }}</button>
          <button type="button" (click)="reloadPage()" [disabled]="busy || pageLoading">{{ tr('Ricarica pagina dal server') }}</button></div>
      </form>
    </details>
  </div>

  <ng-container *ngIf="online.status.signedIn">
    <div class="online-detail" *ngIf="selected as a">
      <div class="od-hero">
        <div>
          <button type="button" class="back" (click)="returnToRegistry()"><span aria-hidden="true">←</span> {{ tr('Tutte le aste') }}</button>
          <h3 id="auction-detail-title" #detailHeading tabindex="-1">{{ a.title }}</h3>
          <div class="online-actions">
            <span class="od-status" [attr.data-state]="a.state">{{ tr(stateLabel(a.state)) }}</span>
            <span class="od-test" *ngIf="a.test">{{ tr('Asta di prova') }}</span>
          </div>
        </div>
        <div class="online-actions od-hero-actions">
          <button type="button" (click)="refreshDetail()" [disabled]="busy">{{ tr('Aggiorna dal server') }}</button>
          <button type="button" class="primary" *ngIf="canEdit(a)" (click)="detailSection = 'publication'; beginEdit(a)" [disabled]="busy || !!online.pendingChange">{{ tr('Modifica asta') }}</button>
          <button type="button" class="primary" *ngIf="winnerMail" (click)="writeToWinner()">{{ tr('Scrivi al vincitore') }}</button>
        </div>
      </div>
      <dl class="od-metrics">
        <div><dt>{{ tr('Offerta guida') }}</dt><dd>{{ a.currentAmount === null ? '—' : euro(a.currentAmount, a.currency) }}</dd></div>
        <div><dt>{{ tr('Offerte valide') }}</dt><dd>{{ a.bidCount }}<small *ngIf="a.cancelledBidCount">{{ a.cancelledBidCount }} {{ tr('annullate') }}</small></dd></div>
        <div><dt>{{ tr('Chiusura') }}</dt><dd><time [attr.datetime]="a.endsAt">{{ when(a.endsAt, 'short') }}</time><small>{{ timeZone }}</small></dd></div>
      </dl>
      <nav class="od-navigation" [attr.aria-label]="tr('Gestione dell’asta')">
        <button type="button" *ngFor="let section of detailSections" [attr.aria-pressed]="detailSection === section.id"
          [attr.aria-controls]="'auction-detail-' + section.id" (click)="detailSection = section.id">{{ tr(section.label) }}</button>
      </nav>
      <div id="auction-detail-publication" class="od-pane" [hidden]="detailSection !== 'publication'">
      <form class="online-edit" *ngIf="editing as e" (ngSubmit)="saveEdit()">
        <h4>{{ tr('Modifica asta pubblicata') }}</h4>
        <p class="online-muted">{{ tr('L’indirizzo pubblico rimane invariato. Le modifiche saranno visibili sui canali scelti.') }}</p>
        <p class="online-note" *ngIf="e.hasBids && !e.isClosed">{{ tr('Sono già presenti offerte: puoi modificare solo descrizione e scadenza.') }}</p>
        <p class="online-note" *ngIf="e.isClosed">{{ tr('L’asta è conclusa: puoi correggere la descrizione senza modificare il risultato.') }}</p>
        <label>{{ tr('Titolo pubblico') }}<input name="title" maxlength="160" [(ngModel)]="e.title" [readonly]="e.hasBids || e.isClosed"></label>
        <label>{{ tr('Descrizione pubblica') }}<textarea name="description" maxlength="1500" rows="4" [(ngModel)]="e.description"></textarea></label>
        <label>{{ tr('Apertura') }}<input name="starts" type="datetime-local" [(ngModel)]="e.startsLocal" [readonly]="e.hasBids || e.hasStarted || e.isClosed"></label>
        <label>{{ tr('Chiusura') }}<input name="ends" type="datetime-local" [(ngModel)]="e.endsLocal" [readonly]="e.isClosed"></label>
        <label>{{ tr('Prezzo di partenza') }} ({{ a.currency }})<input name="starting" inputmode="decimal" [(ngModel)]="e.starting" [readonly]="e.hasBids || e.isClosed"></label>
        <label>{{ tr('Rilancio minimo') }} ({{ a.currency }})<input name="increment" inputmode="decimal" [(ngModel)]="e.increment" [readonly]="e.hasBids || e.isClosed"></label>
        <label>{{ tr('Prezzo di riserva') }} ({{ a.currency }}, {{ tr('facoltativo') }})<input name="reserve" inputmode="decimal" [(ngModel)]="e.reserve" [readonly]="e.hasBids || e.isClosed"></label>
        <div class="online-actions"><button type="button" (click)="editing = null" [disabled]="busy">{{ tr('Annulla') }}</button>
          <button type="submit" class="primary" [disabled]="busy || !!online.pendingChange">{{ tr('Salva modifiche') }}</button></div>
      </form>
      <section class="od-section publication-links" *ngIf="publicAddress(a, 'it') as address" aria-labelledby="publication-channels">
        <h4 id="publication-channels">{{ tr('Canali di pubblicazione') }}</h4>
        <div class="publication-channel">
          <strong>{{ a.personalSite?.host ?? 'Repertica Auctions' }}</strong>
          <div class="online-actions">
            <a *ngIf="address.startsWith('https://')" [href]="address" target="_blank" rel="noopener noreferrer">{{ tr('Italiano') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="publicAddress(a, 'en').startsWith('https://')" [href]="publicAddress(a, 'en')" target="_blank" rel="noopener noreferrer">{{ tr('Inglese') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="!a.personalSite && publicAddress(a, 'fr').startsWith('https://')" [href]="publicAddress(a, 'fr')" target="_blank" rel="noopener noreferrer">{{ tr('Francese') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="!a.personalSite && publicAddress(a, 'es').startsWith('https://')" [href]="publicAddress(a, 'es')" target="_blank" rel="noopener noreferrer">{{ tr('Spagnolo') }} <span aria-hidden="true">↗</span></a>
            <button type="button" class="link" (click)="copyText(address)">{{ tr('Copia indirizzo') }}</button>
          </div>
        </div>
        <div class="publication-channel" *ngIf="a.personalSite?.alsoRepertica && reperticaLink(a, 'it')">
          <strong>Repertica Auctions</strong>
          <div class="online-actions">
            <a *ngIf="reperticaLink(a, 'it').startsWith('https://')" [href]="reperticaLink(a, 'it')" target="_blank" rel="noopener noreferrer">{{ tr('Italiano') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="reperticaLink(a, 'en').startsWith('https://')" [href]="reperticaLink(a, 'en')" target="_blank" rel="noopener noreferrer">{{ tr('Inglese') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="reperticaLink(a, 'fr').startsWith('https://')" [href]="reperticaLink(a, 'fr')" target="_blank" rel="noopener noreferrer">{{ tr('Francese') }} <span aria-hidden="true">↗</span></a>
            <a *ngIf="reperticaLink(a, 'es').startsWith('https://')" [href]="reperticaLink(a, 'es')" target="_blank" rel="noopener noreferrer">{{ tr('Spagnolo') }} <span aria-hidden="true">↗</span></a>
            <button type="button" class="link" (click)="copyText(reperticaLink(a, 'it'))">{{ tr('Copia indirizzo') }}</button>
          </div>
        </div>
        <p class="online-muted" role="status" *ngIf="copyMessage">{{ copyMessage }}</p>
        <div class="online-actions">
          <button type="button" *ngIf="automaticLink(a) as link" (click)="copyText(link)">{{ tr('Copia link nella lingua del visitatore') }}</button>
          <button type="button" (click)="openSharing(a)">{{ tr('Crea grafica per i social nel browser') }}</button>
        </div>
      </section>
      <details class="online-edit" *ngIf="canReferenceArtwork(a)">
        <summary>{{ tr('Collega questa asta a un’opera') }}</summary>
        <p>{{ tr('Scegli la scheda corrispondente nell’archivio. Il collegamento servirà a impedire aste sovrapposte sulla stessa opera.') }}</p>
        <p class="online-note">{{ tr('Controlla attentamente: il collegamento non può essere modificato dopo la conferma.') }}</p>
        <label>{{ tr('Opera nell’archivio') }}
          <select [(ngModel)]="referenceArtworkId" [disabled]="busy"><option value="">{{ tr('Scegli un’opera') }}</option>
            <option *ngFor="let work of artworks" [value]="work.id">{{ work.code }} · {{ work.title }}</option></select>
        </label>
        <button type="button" (click)="referenceArtwork(a)" [disabled]="busy || !referenceArtworkId || !!online.pendingChange">{{ tr('Collega opera') }}</button>
      </details>
      <details class="online-edit" *ngIf="canDeclareFictional(a)">
        <summary>{{ tr('Dichiara prova fittizia') }}</summary>
        <p>{{ tr('Usa questa scelta solo se la prova non rappresenta alcuna opera reale. Le offerte e le email possono funzionare davvero.') }}</p>
        <p class="online-note">{{ tr('La dichiarazione è definitiva. Se la prova rappresenta un’opera reale, collega invece la relativa scheda.') }}</p>
        <button type="button" (click)="declareFictional(a)" [disabled]="busy || !!online.pendingChange">{{ tr('Dichiara prova fittizia') }}</button>
      </details>
      <details class="online-edit" *ngIf="online.canPublish && a.state !== 'cancelled'" open>
        <summary>{{ tr('Opera e fotografie dall’archivio') }}</summary>
        <p>{{ tr('Scegli le fotografie da mantenere online e verifica l’anteprima. Le modifiche verranno inviate solo dopo la tua conferma.') }}</p>
        <p class="online-note" *ngIf="a.bidCount + a.cancelledBidCount > 0">{{ tr('Questa asta ha ricevuto offerte: puoi aggiungere fotografie, ma non sostituire la copertina o rimuovere quelle già pubblicate.') }}</p>
        <div class="archive-picker">
          <label>{{ tr('Cerca nell’archivio') }}
            <input type="search" [(ngModel)]="gallerySearch" [placeholder]="tr('Titolo o codice dell’opera')" [disabled]="busy">
          </label>
          <label>{{ tr('Opera nell’archivio') }}
            <select [ngModel]="galleryArtworkId" [disabled]="busy" (ngModelChange)="selectGalleryArtwork($event)"><option value="">{{ tr('Scegli un’opera') }}</option>
              <option *ngFor="let work of gallerySearchResults" [value]="work.id">{{ work.code }} · {{ work.title }}</option></select>
          </label>
        </div>
        <div class="archive-preview" *ngIf="galleryArtwork as artwork">
          <img *ngIf="archiveCoverPreview" [src]="archiveCoverPreview" [alt]="tr('Copertina nell’archivio')">
          <dl>
            <div><dt>{{ tr('Titolo dell’opera') }}</dt><dd>{{ artwork.title }}</dd></div>
            <div *ngIf="artwork.title_en"><dt>{{ tr('Titolo in inglese') }}</dt><dd>{{ artwork.title_en }}</dd></div>
          </dl>
        </div>
        <p class="online-alert" *ngIf="archiveCoverError" role="alert">{{ archiveCoverError }}</p>
        <rp-auction-gallery-selector [artwork]="galleryArtwork" [language]="language" [disabled]="busy" (choices)="galleryChoices = $event" (ready)="gallerySelectionReady = $event"></rp-auction-gallery-selector>
        <div class="online-actions">
          <button type="button" class="primary" (click)="syncArchiveArtwork(a)" [disabled]="!canSyncArchiveArtwork(a)">{{ tr('Aggiorna l’asta dall’archivio') }}</button>
          <button type="button" (click)="addGallery(a)" [disabled]="busy || !galleryArtworkId || !galleryChoices.length || !!online.pendingChange">{{ tr('Aggiungi fotografie') }}</button>
        </div>
        <p class="online-muted" role="status" *ngIf="archiveSyncProgress">{{ archiveSyncProgress }}</p>
      </details>
      <details class="online-edit" *ngIf="online.canPublish && a.state !== 'cancelled'" [open]="publishedPanelOpen" (toggle)="onPublishedGalleryToggle($event, a)">
        <summary>{{ tr('Gestisci le fotografie pubblicate') }}</summary>
        <p>{{ tr('Scegli la copertina e le fotografie da mantenere online. Le modifiche non cambiano le offerte. Per una nuova foto, aggiungila prima alla galleria qui sopra.') }}</p>
        <p class="online-note" *ngIf="a.bidCount + a.cancelledBidCount > 0">{{ tr('Questa asta ha ricevuto offerte: puoi aggiungere fotografie, ma non sostituire la copertina o rimuovere quelle già pubblicate.') }}</p>
        <p *ngIf="publishedLoading">{{ tr('Caricamento delle fotografie…') }}</p>
        <p role="alert" *ngIf="publishedError">{{ publishedError }}</p>
        <div class="published-photos" *ngIf="publishedOriginal && !publishedLoading">
          <div class="published-photo" *ngFor="let image of publishedImages; let i = index">
            <img *ngIf="publishedPreviews[image]" [src]="publishedPreviews[image]" [alt]="a.title + ' ' + (i + 1)">
            <strong *ngIf="i === 0">{{ tr('Copertina') }}</strong>
            <button type="button" *ngIf="i !== 0" (click)="publishedMakeCover(image)" [disabled]="busy || !!online.pendingChange || a.bidCount + a.cancelledBidCount > 0">{{ tr('Imposta come copertina') }}</button>
            <button type="button" *ngIf="i !== 0" (click)="publishedRemove(image)" [disabled]="busy || !!online.pendingChange || a.bidCount + a.cancelledBidCount > 0">{{ tr('Togli dalla pubblicazione') }}</button>
          </div>
        </div>
        <div class="online-actions" *ngIf="publishedOriginal && !publishedLoading">
          <button type="button" (click)="loadPublishedGallery(a)" [disabled]="busy">{{ tr('Annulla modifiche') }}</button>
          <button type="button" class="primary" (click)="savePublishedGallery(a)" [disabled]="busy || !!online.pendingChange || !publishedDirty">{{ tr('Salva fotografie online') }}</button>
        </div>
      </details>
      <details class="online-edit" *ngIf="online.canPublish && a.state !== 'cancelled'">
        <summary>{{ tr('Video dell’opera') }}</summary>
        <p class="online-muted">{{ tr('Il video sarà visibile nella galleria pubblica dell’asta.') }}</p>
        <label>{{ tr('Link YouTube (facoltativo)') }}<input type="text" inputmode="url" maxlength="300" [(ngModel)]="videoValue" placeholder="https://www.youtube.com/watch?v=…" [disabled]="busy"></label>
        <div class="online-actions"><button type="button" class="primary" (click)="saveVideo(a)" [disabled]="busy || videoRefreshRequired">{{ tr('Salva video online') }}</button></div>
        <p class="online-muted">{{ tr('Per rimuovere il video, lascia vuoto il campo e salva.') }}</p>
      </details>
      <details class="online-edit" *ngIf="online.canPublish && a.state !== 'cancelled'" (toggle)="onPublicInfoToggle($event, a)">
        <summary>{{ tr('Spedizione e contatti pubblici') }}</summary>
        <p class="online-muted">{{ tr('Questi dati saranno visibili sulla pagina dell’asta. Il pagamento viene concordato direttamente con l’acquirente.') }}</p>
        <p *ngIf="publicInfoLoading">{{ tr('Caricamento…') }}</p>
        <p class="online-alert" *ngIf="publicInfoError" role="alert">{{ publicInfoError }}</p>
        <button type="button" (click)="loadPublicInfo(a)" [disabled]="busy || publicInfoLoading || !!online.pendingChange">{{ tr('Carica dati aggiornati') }}</button>
        <ng-container *ngIf="publicInfo && deliveryDraft as delivery">
          <label>{{ tr('Spedizione dell’opera') }}<select [(ngModel)]="delivery.mode">
            <option value="">{{ tr('Da concordare') }}</option><option value="worldwide">{{ tr('Estero su preventivo') }}</option>
            <option value="countries">{{ tr('Solo Paesi o territori selezionati') }}</option><option value="none">{{ tr('Nessuna spedizione') }}</option>
          </select></label>
          <label *ngIf="delivery.mode === 'countries'">{{ tr('Destinazioni ammesse') }}<select multiple size="6" [(ngModel)]="delivery.countries">
            <option *ngFor="let region of shippingRegions" [value]="region.code">{{ region.name }} ({{ region.code }})</option></select></label>
          <label class="online-check" *ngIf="delivery.mode"><input type="checkbox" [(ngModel)]="delivery.pickup"> {{ tr('Accetto il ritiro di persona su accordo') }}</label>
          <label>{{ tr('Paese in cui si trova l’opera') }}<select [(ngModel)]="delivery.originCountry"><option value="">{{ tr('Scegli un Paese') }}</option>
            <option *ngFor="let region of shippingRegions" [value]="region.code">{{ region.name }} ({{ region.code }})</option></select></label>
          <label>{{ tr('Città di partenza') }}<input type="text" maxlength="80" [(ngModel)]="delivery.originCity"></label>
          <label *ngIf="delivery.mode !== 'none'">{{ tr('Stima minima spedizione nazionale') }} ({{ a.currency }})<input type="text" inputmode="decimal" maxlength="28" [(ngModel)]="delivery.estimateMin"></label>
          <label *ngIf="delivery.mode !== 'none'">{{ tr('Stima massima spedizione nazionale') }} ({{ a.currency }})<input type="text" inputmode="decimal" maxlength="28" [(ngModel)]="delivery.estimateMax"></label>
          <label>{{ tr('Recapito pubblico: email o link HTTPS') }}<input type="text" maxlength="512" [(ngModel)]="delivery.contact"></label>
          <span>{{ tr('Metodi di pagamento accettati') }}</span>
          <label class="online-check" *ngFor="let method of paymentMethods"><input type="checkbox" [ngModel]="delivery.paymentMethods.includes(method)" (ngModelChange)="togglePaymentMethod(method, $event)"> {{ tr(paymentMethodLabel(method)) }}</label>
          <label>{{ tr('Altri metodi di pagamento (facoltativi)') }}<input type="text" maxlength="160" [(ngModel)]="delivery.otherPaymentMethods"></label>
          <div class="online-actions"><button type="button" class="primary" (click)="saveDelivery(a)" [disabled]="busy || !!online.pendingChange">{{ tr('Salva spedizione e contatti') }}</button></div>
        </ng-container>
      </details>
      <details class="online-edit" *ngIf="online.canPublish && a.state !== 'cancelled'" (toggle)="onPublicInfoToggle($event, a)">
        <summary>{{ tr('Traduzioni pubbliche dell’opera') }}</summary>
        <p class="online-muted">{{ tr('Puoi aggiornare una lingua alla volta senza cambiare le altre traduzioni.') }}</p>
        <p *ngIf="publicInfoLoading">{{ tr('Caricamento…') }}</p>
        <p class="online-alert" *ngIf="publicInfoError" role="alert">{{ publicInfoError }}</p>
        <button type="button" (click)="loadPublicInfo(a)" [disabled]="busy || publicInfoLoading || !!online.pendingChange">{{ tr('Carica dati aggiornati') }}</button>
        <ng-container *ngIf="publicInfo as info">
          <p *ngIf="info.translations.sourceLanguage">{{ tr('Lingua originale dell’opera') }}: {{ info.translations.sourceLanguage }}</p>
          <label>{{ tr('Lingua della traduzione') }}<select [(ngModel)]="translationLanguage">
            <option *ngFor="let language of publicLanguages" [value]="language" [disabled]="info.translations.sourceLanguage?.split('-')?.[0] === language">{{ languageName(language) }}</option></select></label>
          <label>{{ tr('Titolo tradotto') }}<input type="text" maxlength="160" [(ngModel)]="translationDrafts[translationLanguage].title"></label>
          <label>{{ tr('Descrizione tradotta') }}<textarea rows="4" maxlength="1500" [(ngModel)]="translationDrafts[translationLanguage].description"></textarea></label>
          <div class="online-actions"><button type="button" class="primary" (click)="saveTranslation(a)" [disabled]="busy || !!online.pendingChange || info.translations.sourceLanguage?.split('-')?.[0] === translationLanguage">{{ tr('Salva traduzione') }}</button></div>
        </ng-container>
      </details>

      </div>
      <div id="auction-detail-overview" class="od-pane" [hidden]="detailSection !== 'overview'">
      <p class="online-note" *ngIf="a.closedWithoutAward">{{ tr('Asta chiusa anticipatamente senza aggiudicazione.') }} <span *ngIf="a.closedAt">{{ when(a.closedAt, 'medium') }}</span></p>
      <dl class="od-grid od-facts">
        <div *ngIf="a.state === 'upcoming' || a.state === 'live'"><dt>{{ tr('Prossima offerta minima') }}</dt><dd>{{ euro(a.minimumNextBidAmount, a.currency) }}</dd></div>
        <div><dt>{{ tr('Prezzo di riserva') }}</dt><dd>{{ a.reserveAmount === null ? tr('Nessuno') : euro(a.reserveAmount, a.currency) + ' · ' + tr(a.reserveMet ? 'raggiunto' : 'non raggiunto') }}</dd></div>
        <div><dt>{{ tr('Inizio') }}</dt><dd>{{ when(a.startsAt, 'medium') }} <small>{{ timeZone }} · UTC {{ a.startsAt.slice(0, 16).replace('T', ' ') }}</small></dd></div>
        <div><dt>{{ tr('Chiusura') }}</dt><dd>{{ when(a.endsAt, 'medium') }} <small>{{ timeZone }} · UTC {{ a.endsAt.slice(0, 16).replace('T', ' ') }}</small></dd></div>
        <div *ngIf="a.maxEndsAt !== a.endsAt"><dt>{{ tr('Chiusura massima con proroghe') }}</dt><dd>{{ when(a.maxEndsAt, 'medium') }}</dd></div>
        <div *ngIf="a.winningAmount !== null"><dt>{{ tr('Offerta vincente') }}</dt><dd>{{ euro(a.winningAmount, a.currency) }}</dd></div>
        <div><dt>{{ tr('Partecipanti') }}</dt><dd>{{ contactsAvailable ? participants.length : '—' }}</dd></div>
        <div><dt>{{ tr('Ultima offerta') }}</dt><dd>{{ latestBid ? euro(latestBid.amount, a.currency) : tr('Nessuna offerta') }}</dd></div>
        <div><dt>{{ tr('Ultimo aggiornamento') }}</dt><dd>{{ loadedAt ? when(loadedAt, 'short') : tr('Mai') }}</dd></div>
      </dl>
      <div class="online-note" *ngIf="a.test">
        <p>{{ tr('Nel browser accedi con lo stesso account, apri questa asta e scegli Apri la tua asta di prova. Il collegamento diretto richiede una sessione privata.') }}</p>
        <button type="button" (click)="openManagement()" [disabled]="busy">{{ tr('Apri la gestione delle aste nel browser') }}</button>
      </div>
      <p class="online-note" *ngIf="a.state === 'awarded'">{{ tr('Aggiudicazione non significa pagamento: nessuna vendita viene registrata automaticamente nell’archivio.') }}</p>
      <p class="online-alert" *ngIf="consistency === 'mismatch'">{{ tr('Offerta guida e cronologia del server non coincidono: aggiorna dal server. Nulla viene corretto qui.') }}</p>

      <section class="od-section" aria-labelledby="od-pay" *ngIf="a.payment && a.payment.status !== 'none'">
        <h4 id="od-pay">{{ tr('Pagamento del vincitore') }}</h4>
        <dl class="od-grid">
          <div><dt>{{ tr('Stato del pagamento') }}</dt><dd [attr.data-payment]="a.payment.status">{{ paymentStatusLabel(a.payment) }}</dd></div>
          <div *ngIf="a.payment.status !== 'paid'"><dt>{{ tr('Termine di pagamento') }}</dt><dd>{{ when(a.payment.dueAt, 'medium') }}</dd></div>
          <div *ngIf="a.payment.status === 'paid'"><dt>{{ tr('Pagamento registrato il') }}</dt><dd>{{ when(a.payment.paidAt, 'medium') }}</dd></div>
          <div *ngIf="a.payment.round > 1"><dt>{{ tr('Vincitore numero') }}</dt><dd>{{ a.payment.round }}</dd></div>
          <div><dt>{{ tr('Se non paga') }}</dt><dd>{{ tr(a.payment.ifUnpaid === 'cancel_sale' ? 'La vendita viene annullata' : 'Passa al secondo miglior offerente') }}</dd></div>
        </dl>
        <p class="online-muted" *ngIf="a.payment.status === 'awaiting'">{{ tr('Sulla piattaforma non passano pagamenti: quando il vincitore paga, registralo qui. Se il termine scade senza pagamento potrai applicare la scelta fatta alla pubblicazione.') }}</p>
        <p class="online-note" *ngIf="a.payment.status === 'overdue'">{{ tr('Il termine è scaduto. Se il vincitore non ha pagato puoi applicare la scelta fatta alla pubblicazione.') }}</p>
        <div class="online-actions" *ngIf="a.payment.status !== 'paid'">
          <button type="button" class="primary" (click)="recordPayment('paid')" [disabled]="busy || paymentRefreshRequired">{{ tr('Il vincitore ha pagato') }}</button>
          <button type="button" class="danger" *ngIf="a.payment.status === 'overdue'" (click)="recordPayment('unpaid')" [disabled]="busy || paymentRefreshRequired">{{ tr(a.payment.ifUnpaid === 'cancel_sale' ? 'Non ha pagato: annulla la vendita' : 'Non ha pagato: passa al secondo miglior offerente') }}</button>
        </div>
      </section>
      <details class="od-section" *ngIf="!a.test && online.canPublish && a.personalSite?.alsoRepertica !== false" (toggle)="onAnalyticsToggle($event,a)">
        <summary>{{ tr('Statistiche dell’asta') }}</summary>
        <p class="online-muted">{{ tr('Le visite comprendono solo chi ha acconsentito alle statistiche. Le offerte provengono dal registro dell’asta.') }}</p>
        <label>{{ tr('Periodo') }}<select [ngModel]="analyticsDays" (ngModelChange)="changeAnalyticsDays(a,$event)">
          <option [ngValue]="7">7 {{ tr('giorni') }}</option><option [ngValue]="30">30 {{ tr('giorni') }}</option><option [ngValue]="90">90 {{ tr('giorni') }}</option></select></label>
        <button type="button" (click)="loadAnalytics(a)" [disabled]="analyticsLoading">{{ tr('Aggiorna statistiche') }}</button>
        <p *ngIf="analyticsLoading">{{ tr('Caricamento…') }}</p><p class="online-alert" *ngIf="analyticsError" role="alert">{{ analyticsError }}</p>
        <ng-container *ngIf="analytics as s">
          <dl class="od-grid"><div><dt>{{ tr('Visite') }}</dt><dd>{{ s.views }}</dd></div><div><dt>{{ tr('Sessioni con consenso') }}</dt><dd>{{ s.sessions }}</dd></div>
            <div><dt>{{ tr('Offerte valide') }}</dt><dd>{{ s.bids }}</dd></div><div><dt>{{ tr('Sessioni attive negli ultimi 5 minuti') }}</dt><dd>{{ s.activeVisitors }}</dd></div></dl>
          <p class="online-muted">{{ tr('Dati di traffico dal') }} {{ s.recordedSince }} · {{ tr('giorni in UTC') }} · {{ tr('Ultimo aggiornamento') }}: {{ when(s.generatedAt,'short') }}</p>
          <details><summary>{{ tr('Andamento giornaliero') }}</summary><div class="table-scroll"><table class="online-table">
            <thead><tr><th>{{ tr('Data') }}</th><th>{{ tr('Visite') }}</th><th>{{ tr('Sessioni') }}</th><th>{{ tr('Offerte') }}</th></tr></thead>
            <tbody><tr *ngFor="let day of s.series"><td>{{ day.date }}</td><td>{{ day.date < s.recordedSince ? '—' : day.views }}</td><td>{{ day.date < s.recordedSince ? '—' : day.sessions }}</td><td>{{ day.bids }}</td></tr></tbody>
          </table></div></details>
          <details *ngIf="s.sources.length"><summary>{{ tr('Provenienza delle visite') }}</summary><ul class="od-list"><li *ngFor="let source of s.sources">{{ tr(analyticsSource(source.name)) }} · {{ source.views }}</li></ul></details>
        </ng-container>
      </details>
      </div>

      <div id="auction-detail-bids" class="od-pane" [hidden]="detailSection !== 'bids'">
      <section class="od-section" aria-labelledby="od-comm">
        <div class="online-row">
          <div>
            <h4 id="od-comm">{{ tr('Email dei partecipanti') }}</h4>
            <p class="online-muted">{{ tr('Da incollare nel campo Ccn della tua posta. Solo chi ha verificato l’email.') }}</p>
          </div>
          <button type="button" class="primary" (click)="copyEmails()" [disabled]="!emailList">{{ tr('Copia tutte') }}</button>
        </div>
        <textarea readonly rows="3" [value]="emailList" [attr.aria-label]="tr('Email dei partecipanti')" [placeholder]="tr('Nessuna email disponibile.')"></textarea>
        <div class="od-filters">
          <label class="online-check"><input type="checkbox" [(ngModel)]="excludeLeading"> {{ tr('Escludi chi è in testa') }}</label>
          <label class="online-check"><input type="checkbox" [(ngModel)]="excludeBlocked"> {{ tr('Escludi gli indirizzi bloccati') }}</label>
        </div>
        <p class="online-status" role="status" *ngIf="copyMessage">{{ copyMessage }}</p>
      </section>

      <section class="od-section" aria-labelledby="od-bid-history">
      <h4 id="od-bid-history">{{ tr('Cronologia delle offerte') }}</h4>
      <p class="online-muted">{{ tr('Le email degli offerenti sono riservate. Una copia delle offerte può essere conservata su questo computer per la consultazione offline.') }}</p>
      <p class="online-muted" *ngIf="!bids.length">{{ tr('Nessuna offerta ricevuta.') }}</p>
      <div class="table-scroll" *ngIf="bids.length"><table class="online-table">
        <caption class="sr-only">{{ tr('Offerte ricevute, dalla prima all’ultima') }}</caption>
        <thead><tr><th>{{ tr('Ora') }}</th><th>{{ tr('Importo') }}</th><th>{{ tr('Offerente') }}</th><th>{{ tr('Email') }}</th><th>{{ tr('Stato') }}</th><th><span class="sr-only">{{ tr('Azione') }}</span></th></tr></thead>
        <tbody><tr *ngFor="let b of bids" [class.cancelled]="b.state === 'cancelled'">
          <td>{{ when(b.placedAt, 'medium') }}</td><td class="amount">{{ euro(b.amount, a.currency) }}</td><td>{{ b.bidderLabel }}<small *ngIf="b.bidderName">{{ b.bidderName }}</small></td>
          <td>{{ b.bidderEmail ?? tr('non disponibile') }}</td>
          <td>{{ b.state === 'cancelled' ? tr('Annullata') : (b.isLeading ? tr('Guida') : tr('Valida')) }}
            <small *ngIf="b.state === 'cancelled'">{{ when(b.cancelledAt, 'short') }} · {{ tr(reasonLabel(b.cancelReason)) }}<span *ngIf="b.cancelNote"> · {{ b.cancelNote }}</span></small></td>
          <td><button type="button" *ngIf="canCancel(b)" (click)="askCancel(b)"
            [attr.aria-label]="tr('Annulla offerta') + ': ' + euro(b.amount, a.currency) + ' ' + b.bidderLabel">{{ tr('Annulla offerta') }}</button>
            <button type="button" class="danger" *ngIf="canCancel(b) && b.bidderEmail" (click)="askCancel(b, true)"
              [attr.aria-label]="tr('Annulla e blocca') + ': ' + euro(b.amount, a.currency) + ' ' + b.bidderLabel">{{ tr('Annulla e blocca') }}</button></td>
        </tr></tbody>
      </table></div>

      <form class="online-cancel" *ngIf="cancelling as c" (ngSubmit)="confirmCancel()" role="group" [attr.aria-label]="tr('Annullamento')">
        <strong>{{ tr('Annullare questa offerta?') }}</strong>
        <p>{{ euro(c.bid.amount, a.currency) }} · {{ c.bid.bidderLabel }}<span *ngIf="c.bid.bidderName"> · {{ c.bid.bidderName }}</span> · {{ c.bid.bidderEmail ?? tr('non disponibile') }}</p>
        <p class="online-muted">{{ tr('L’offerta resta nella cronologia come annullata. Il server ricalcola l’offerta guida; la chiusura non cambia. Anche dopo la chiusura: in quel caso viene ricalcolato il vincitore.') }}</p>
        <label>{{ tr('Motivo') }}
          <select name="reason" [(ngModel)]="c.reason" [disabled]="!!c.operation">
            <option *ngFor="let r of reasons" [value]="r">{{ tr(reasonLabel(r)) }}</option>
          </select></label>
        <label>{{ tr('Nota riservata (facoltativa, massimo 500 caratteri)') }}
          <textarea name="note" rows="3" maxlength="500" [(ngModel)]="c.note" [readonly]="!!c.operation"></textarea></label>
        <label class="online-check"><input type="checkbox" name="blockEmail" [(ngModel)]="c.blockEmail" [disabled]="!!c.operation || !c.bid.bidderEmail">
          {{ tr('Blocca questo indirizzo email per le mie aste') }}</label>
        <div class="online-row">
          <button type="button" (click)="cancelling = null" [disabled]="busy">{{ tr('Indietro') }}</button>
          <button type="submit" class="danger" [disabled]="busy">{{ c.operation ? tr('Riprova la stessa richiesta') : tr('Annulla l’offerta') }}</button>
        </div>
      </form>
      </section>

      <section class="od-section" aria-labelledby="od-part">
        <h4 id="od-part">{{ tr('Partecipanti') }}</h4>
        <p class="online-muted">{{ tr('Chi ha verificato l’email per questa asta.') }}</p>
        <p class="online-alert" *ngIf="participantsError">{{ participantsError }}</p>
        <p class="online-muted" *ngIf="!contactsAvailable">{{ tr('Contatti non disponibili: il server non può leggerli.') }}</p>
        <div class="table-scroll" *ngIf="participants.length"><table class="online-table">
          <caption class="sr-only">{{ tr('Partecipanti') }}</caption>
          <thead><tr><th>{{ tr('Nome') }}</th><th>{{ tr('Email') }}</th><th>{{ tr('Stato') }}</th><th>{{ tr('Offerte valide') }}</th><th>{{ tr('Verifica') }}</th></tr></thead>
          <tbody><tr *ngFor="let p of participants" [class.cancelled]="p.status === 'blocked'">
            <td>{{ p.name ?? tr('Senza nome') }}</td><td>{{ p.email }}</td>
            <td>{{ tr(p.status === 'blocked' ? 'Bloccato' : 'Verificato') }}<small *ngIf="p.isLeading">{{ tr('In testa') }}</small></td>
            <td>{{ p.validBidCount }}</td><td>{{ p.verifiedAt ? when(p.verifiedAt, 'short') : '—' }}</td>
          </tr></tbody>
        </table></div>
        <p class="online-muted" *ngIf="contactsAvailable && !participants.length && !participantsError">{{ tr('Nessun partecipante ha ancora verificato l’email.') }}</p>
      </section>
      </div>

      <div id="auction-detail-settings" class="od-pane" [hidden]="detailSection !== 'settings'">
      <section class="od-section" aria-labelledby="od-tech">
        <h4 id="od-tech">{{ tr('Dettagli e impostazioni') }}</h4>
        <div class="online-actions">
          <button type="button" class="danger" *ngIf="canClose(a)" (click)="beginClose(a)" [disabled]="busy || !!online.pendingChange">{{ tr('Chiudi anticipatamente') }}</button>
          <button type="button" class="danger" *ngIf="a.test" (click)="removeTest()" [disabled]="busy">{{ tr('Elimina l’asta di prova') }}</button>
        </div>
        <div class="online-edit" *ngIf="closing as c">
          <strong>{{ tr('Chiusura anticipata senza vincitore') }}</strong>
          <p class="online-muted">{{ tr('Gli avvisi agli offerenti vengono messi in coda. Offerte e cronologia restano disponibili.') }}</p>
          <label>{{ tr('Messaggio agli offerenti (facoltativo)') }}<textarea rows="4" maxlength="1000" [(ngModel)]="c.message"></textarea></label>
          <label class="online-check"><input type="checkbox" [(ngModel)]="c.removeFromSite"> {{ tr('Rimuovi l’asta dalle pagine pubbliche') }}</label>
          <p class="online-muted" *ngIf="c.removeFromSite">{{ tr('La rimozione dalle pagine pubbliche è definitiva.') }}</p>
          <div class="online-actions"><button type="button" (click)="closing=null" [disabled]="busy">{{ tr('Annulla') }}</button>
            <button type="button" class="danger" (click)="closeEarly(a)" [disabled]="busy || !!online.pendingChange">{{ tr('Conferma chiusura') }}</button></div>
        </div>
        <details *ngIf="a.publicVisibility && (a.state === 'awarded' || a.state === 'not_awarded')">
          <summary>{{ tr('Visibilità pubblica') }}</summary>
          <p *ngIf="a.publicVisibility.removed">{{ tr('Questa asta è stata rimossa e non è visibile al pubblico.') }}</p>
          <ng-container *ngIf="!a.publicVisibility.removed">
            <p class="online-muted">{{ tr('Puoi nascondere o mostrare l’asta conclusa; offerte e cronologia restano conservate.') }}</p>
            <p>{{ tr(a.publicVisibility.public ? 'Visibile al pubblico' : 'Non visibile al pubblico') }}</p>
            <button type="button" (click)="setVisibility(a, !a.publicVisibility.public)" [disabled]="busy || !!online.pendingChange">{{ tr(a.publicVisibility.public ? 'Nascondi asta conclusa' : 'Mostra asta conclusa') }}</button>
          </ng-container>
        </details>

        <details>
          <summary>{{ tr('Configurazione dell’asta') }}</summary>
          <dl class="od-grid">
            <div><dt>{{ tr('Prezzo di partenza') }}</dt><dd>{{ euro(a.startingAmount, a.currency) }}</dd></div>
            <div><dt>{{ tr('Rilancio minimo') }}</dt><dd>{{ euro(a.minimumIncrementAmount, a.currency) }}</dd></div>
            <div><dt>{{ tr('Prezzo di riserva') }}</dt><dd>{{ a.reserveAmount === null ? tr('Nessuno') : euro(a.reserveAmount, a.currency) }}</dd></div>
            <div><dt>{{ tr('Proroga finale') }}</dt><dd>{{ tr('Un’offerta negli ultimi 2 minuti prolunga la chiusura di 2 minuti.') }}</dd></div>
            <div *ngIf="terms as t"><dt>{{ tr('Versione del regolamento') }}</dt><dd>{{ t.rulesVersion }}</dd></div>
            <div *ngIf="terms as t"><dt>{{ tr('Asta conclusa visibile al pubblico') }}</dt><dd>{{ tr((a.publicVisibility?.public ?? t.showClosedPublicly) ? 'Sì' : 'No') }}</dd></div>
            <div><dt>{{ tr('Identificativo asta') }}</dt><dd>{{ a.auctionId }}</dd></div>
            <div><dt>{{ tr('Versione dei dati') }}</dt><dd>{{ a.version }}</dd></div>
          </dl>
        </details>

        <details>
          <summary>{{ tr('Contatto con il vincitore') }}</summary>
          <p class="online-muted" *ngIf="!terms">{{ tr('Condizioni non disponibili per questa asta.') }}</p>
          <ng-container *ngIf="terms as t">
            <dl class="od-grid">
              <div><dt>{{ tr('La tua email') }}</dt><dd>{{ t.artistEmail }}</dd></div>
              <div *ngIf="t.payment"><dt>{{ tr('Termine di pagamento') }}</dt><dd>{{ paymentWindow(t.payment.windowHours) }}</dd></div>
              <div *ngIf="t.payment"><dt>{{ tr('Se non paga') }}</dt><dd>{{ tr(t.payment.ifUnpaid === 'cancel_sale' ? 'La vendita viene annullata' : 'Passa al secondo miglior offerente') }}</dd></div>
              <div><dt>{{ tr('Contatto con il vincitore') }}</dt><dd>{{ tr(t.winner.mode === 'custom_email' ? (t.winner.automatic ? 'Il vincitore riceve un’email automatica nella sua lingua' : 'Il vincitore riceve una mia email di vittoria') : 'Ricevo i dati del vincitore e lo contatto io') }}</dd></div>
            </dl>
            <ng-container *ngIf="customWinner(t) as w">
              <p class="od-label">{{ tr('Oggetto') }}</p><p class="od-text">{{ w.subject }}</p>
              <p class="od-label">{{ tr('Messaggio') }}</p><p class="od-text">{{ w.body }}</p>
            </ng-container>
          </ng-container>
        </details>

        <details>
          <summary>{{ tr('Email bloccate e domini temporanei') }}</summary>
          <p class="online-muted">{{ tr('Un indirizzo bloccato non può più verificare l’email nelle tue aste. Se lo sblocchi, chi era già stato escluso dovrà verificare di nuovo.') }}</p>
          <p class="online-alert" role="alert" *ngIf="policyError">{{ policyError }}</p>
          <form class="od-block" (ngSubmit)="blockAddress()">
            <label>{{ tr('Email da bloccare') }}<input type="email" name="blockEmail" autocomplete="off" [(ngModel)]="blockEmailValue"></label>
            <label>{{ tr('Motivo (facoltativo)') }}<input type="text" name="blockReason" maxlength="200" [(ngModel)]="blockReasonValue"></label>
            <button type="submit" class="danger" [disabled]="busy || !blockEmailValue.trim()">{{ tr('Blocca email') }}</button>
          </form>
          <p class="online-muted" *ngIf="policy">{{ tr('Blocchi attivi') }}: {{ policy.blockedEmails.length }}</p>
          <ul class="od-list" *ngIf="policy?.blockedEmails?.length">
            <li *ngFor="let b of policy!.blockedEmails">
              <div><strong>{{ b.emailHint ?? tr('Indirizzo non indicato') }}</strong>
                <small>{{ blockReason(b.reason) }} · {{ when(b.blockedAt, 'short') }}</small></div>
              <button type="button" (click)="removeBlock(b.id)" [disabled]="busy">{{ tr('Rimuovi blocco') }}</button>
            </li>
          </ul>
          <p class="online-muted" *ngIf="policy && !policy.blockedEmails.length">{{ tr('Nessuna email bloccata.') }}</p>
          <h5>{{ tr('Domini email temporanei') }}</h5>
          <p class="online-muted" *ngIf="policy">{{ policy.disposableDomains.count }} {{ tr('domini bloccati dalla piattaforma') }} ·
            {{ policy.disposableDomains.syncedAt ? tr('aggiornati il') + ' ' + when(policy.disposableDomains.syncedAt, 'short') : tr('lista non ancora aggiornata') }}</p>
          <p class="online-muted">{{ tr('La lista dei domini temporanei è della piattaforma, uguale per tutti gli artisti: si aggiorna ogni giorno e da qui si può solo consultare.') }}</p>
        </details>
      </section>
      </div>
    </div>
  </ng-container>
</section>`,
  styleUrl: './auction-online.component.css',
})
export class AuctionOnlineComponent implements OnInit, OnDestroy {
  @Input() language: AppLanguage = 'en';
  @Input() artworks: Artwork[] = [];
  @ViewChild('registerHeading') private registerHeading?: ElementRef<HTMLElement>;
  @ViewChild('detailHeading') set detailHeading(heading: ElementRef<HTMLElement> | undefined) {
    if (heading) requestAnimationFrame(() => heading.nativeElement.focus());
  }
  registryQuery = '';
  registryState: AuctionState | '' = '';
  gallerySearch = '';
  readonly registryStates: AuctionState[] = ['live', 'upcoming', 'ended', 'awarded', 'not_awarded', 'cancelled', 'unknown'];
  readonly detailSections = [
    { id: 'overview', label: 'Panoramica' },
    { id: 'publication', label: 'Pubblicazione' },
    { id: 'bids', label: 'Offerte e partecipanti' },
    { id: 'settings', label: 'Impostazioni' },
  ] as const;
  detailSection: typeof this.detailSections[number]['id'] = 'overview';

  private matchesSearch(title: string, query: string): boolean {
    const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase(this.language);
    return normalize(title).includes(normalize(query.trim()));
  }

  get matchingAuctions(): AuctionSummary[] {
    return this.displayedAuctions.filter(a => (!this.registryState || a.state === this.registryState) && this.matchesSearch(a.title, this.registryQuery));
  }

  get matchingLocalAuctions(): StudioAuction[] {
    return this.registryState ? [] : this.localAuctions.filter(a => this.matchesSearch(a.title, this.registryQuery));
  }

  get gallerySearchResults(): Artwork[] {
    return this.artworks.filter(work => work.id === this.galleryArtworkId
      || this.matchesSearch(`${work.code} ${work.title} ${work.title_en ?? ''}`, this.gallerySearch));
  }
  /** The artist asks to write to the winner: the mail window opens with this draft (nothing is sent). */
  @Output() readonly composeToWinner = new EventEmitter<WinnerMailDraft>();
  readonly timeZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } })();
  private detailTimer: ReturnType<typeof setInterval> | null = null;
  private currentAuctions: AuctionSummary[] = [];
  studioAuctions:StudioAuction[]=[];
  historicDetail:HistoricAuction|null=null;
  historicEditing:{id:string;title:string;notes:string;status:string;startsLocal:string;endsLocal:string;originalStartsLocal:string;originalEndsLocal:string;originalStarts:string|null;originalEnds:string|null;starting:string;increment:string;reserve:string;shipping:string;payment:string;contact:string}|null=null;
  savedBids:BidSnapshot|null=null;
  savedBidsCurrency: AuctionCurrency = 'EUR';
  private savedBidsRequest = 0;
  videoValue = '';
  videoRefreshRequired=false;
  telegramStatus:TelegramStatus|null=null;
  telegramLink:TelegramLink|null=null;
  telegramBusy=false;
  telegramError='';
  private telegramRequest=0;
  analytics:AuctionAnalytics|null=null;
  analyticsDays:AnalyticsDays=7;
  analyticsLoading=false;
  analyticsError='';
  private analyticsRequest=0;
  analyticsSource(name:string):string {return ({direct:'Diretto o sconosciuto',repertica:'Repertica',search:'Motori di ricerca',social:'Social',other:'Altri siti'} as Record<string,string>)[name] ?? name;}
  publicInfo:Awaited<ReturnType<AuctionOnlineService['publicAuctionDetails']>> | null = null;
  publicInfoLoading=false;
  publicInfoError='';
  deliveryDraft:DeliveryDraft|null=null;
  readonly paymentMethods=PAYMENT_METHODS;
  readonly publicLanguages=PUBLIC_AUCTION_LANGUAGES;
  translationLanguage:PublicAuctionLanguage='en';
  translationDrafts:Record<PublicAuctionLanguage,PublicTextDraft>=newAuctionTranslations().translations;
  private regionLanguage='';
  private regionChoices:{code:string;name:string}[]=[];
  get shippingRegions():{code:string;name:string}[] {
    if (this.regionLanguage!==this.language) { this.regionLanguage=this.language; const names=new Intl.DisplayNames([this.language],{type:'region'});
      this.regionChoices=SHIPPING_REGIONS.map(code=>({code,name:names.of(code) ?? code})).sort((a,b)=>a.name.localeCompare(b.name,this.language)); }
    return this.regionChoices;
  }
  languageName(language:PublicAuctionLanguage):string {return new Intl.DisplayNames([this.language],{type:'language'}).of(language) ?? language;}
  isPublicLanguage(value:string):boolean {return (PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(value);}
  paymentMethodLabel(method:PaymentMethod):string {return {bank_transfer:'Bonifico bancario',card:'Carta',paypal:'PayPal',cash_on_collection:'Contanti al ritiro'}[method];}
  togglePaymentMethod(method:PaymentMethod,checked:boolean):void {
    if (this.deliveryDraft) this.deliveryDraft.paymentMethods=PAYMENT_METHODS.filter(item=>item===method ? checked : this.deliveryDraft!.paymentMethods.includes(item));
  }
  savedBidsError='';
  get auctions(): AuctionSummary[] {
    return this.online.status.signedIn && this.online.cache?.tenantId === this.online.tenantId
      ? this.online.cache.auctions : this.currentAuctions;
  }
  set auctions(value: AuctionSummary[]) { this.currentAuctions = value; }
  get displayedAuctions():AuctionSummary[] { return this.online.status.signedIn?this.auctions:(this.online.cache?.auctions ?? []); }
  get localAuctions():StudioAuction[] { return this.studioAuctions.filter(h=>!this.displayedAuctions.some(a=>h.remote_id && a.auctionId===h.remote_id)); }
  historicFor(remoteId:string):StudioAuction|null {return this.studioAuctions.find(h=>h.remote_id===remoteId) ?? null;}
  async editHistoric(a:StudioAuction):Promise<void> {
    try {
      const data=await invoke<Record<string,unknown>>('studio_auction_evidence',{auctionId:a.id});
      const detail=(data['auction'] ?? {}) as Record<string,unknown>;
      const starts=a.starts_at?utcToLocalInput(a.starts_at):'',ends=a.ends_at?utcToLocalInput(a.ends_at):'';
      this.historicEditing={id:a.id,title:a.title,notes:a.internal_notes ?? '',status:a.source_status,startsLocal:starts,endsLocal:ends,originalStartsLocal:starts,originalEndsLocal:ends,originalStarts:a.starts_at,originalEnds:a.ends_at,starting:centsToEuro(a.starting_cents),increment:centsToEuro(a.increment_cents),reserve:a.reserve_cents===null?'':centsToEuro(a.reserve_cents),shipping:centsToEuro(a.shipping_cents),payment:String(detail['stato_pagamento'] ?? ''),contact:String(detail['stato_contatto_vincitore'] ?? '')};
    } catch {this.error=this.tr('Impossibile leggere lo storico aste importato.');}
  }
  async saveHistoric():Promise<void> {
    const d=this.historicEditing;if(!d)return;
    const starting=euroToCents(d.starting),increment=euroToCents(d.increment),shipping=euroToCents(d.shipping),reserve=d.reserve.trim()?euroToCents(d.reserve):null;
    if(starting===null||increment===null||shipping===null||(d.reserve.trim()&&reserve===null)){this.error=this.tr('Controlla gli importi inseriti.');return;}
    const starts=d.startsLocal===d.originalStartsLocal?d.originalStarts:(d.startsLocal?localInputToUtc(d.startsLocal):null);
    const ends=d.endsLocal===d.originalEndsLocal?d.originalEnds:(d.endsLocal?localInputToUtc(d.endsLocal):null);
    if((d.startsLocal&&!starts)||(d.endsLocal&&!ends)||(starts&&ends&&Date.parse(starts)>Date.parse(ends))){this.error=this.tr('Controlla le date inserite.');return;}
    try {await invoke('update_studio_auction',{auctionId:d.id,input:{title:d.title,notes:d.notes||null,source_status:d.status,starts_at:starts,ends_at:ends,starting_cents:starting,increment_cents:increment,reserve_cents:reserve,shipping_cents:shipping,payment_status:d.payment||null,winner_contact_status:d.contact||null}});
      this.studioAuctions=await invoke<StudioAuction[]>('list_studio_auctions');this.historicEditing=null;
      const updated=this.studioAuctions.find(a=>a.id===d.id);if(updated&&this.historicDetail)await this.openHistoric(updated);
    } catch (err) {this.error=String(err)||this.tr('Operazione non riuscita.');}
  }
  historicStatus(a:StudioAuction):string {return a.observed_status==='closed'?this.tr('Chiusa'):(a.observed_status || this.tr('Non verificato'));}
  async openHistoric(a:StudioAuction):Promise<void> {
    this.selected=null;this.historicDetail=null;
    try {const data=await invoke<Record<string,unknown>>('studio_auction_evidence',{auctionId:a.id});
      this.historicDetail={id:a.id,artwork_id:a.artwork_id,artwork_title:a.artwork_title,artwork_code:a.artwork_code,imported_at:'',data};
    } catch {this.error=this.tr('Impossibile leggere lo storico aste importato.');}
  }
  async saveHistoricEntry(edit:{auctionId:string;sourceId:string;input:Record<string,unknown>}):Promise<void>{
    try {await invoke('update_studio_auction_entry',edit);const a=this.studioAuctions.find(v=>v.id===edit.auctionId);if(a)await this.openHistoric(a);}
    catch(err){this.error=String(err)||this.tr('Operazione non riuscita.');}
  }
  selected: AuctionSummary | null = null;
  referenceArtworkId = '';
  galleryArtworkId = '';
  galleryChoices: GalleryChoice[] = [];
  gallerySelectionReady = false;
  archiveCoverPreview = '';
  archiveCoverError = '';
  archiveSyncProgress = '';
  private archiveCoverDigest = '';
  private archiveCoverGeneration = 0;
  get galleryArtwork():Artwork|null { return this.artworks.find(a=>a.id===this.galleryArtworkId) ?? null; }
  publishedOriginal:(PublishedGallery & {nativeRevision:number;accountBinding:string})|null = null;
  publishedImages:string[] = [];
  publishedPreviews:Record<string,string> = {};
  publishedLoading = false;
  publishedError = '';
  private publishedGeneration = 0;
  publishedPanelOpen = false;
  private observedSessionRevision = -1;
  private sessionSubscription?: Subscription;
  get publishedDirty():boolean { return !!this.publishedOriginal && JSON.stringify(this.publishedImages) !== JSON.stringify(this.publishedOriginal.images); }

  async selectGalleryArtwork(id: string): Promise<void> {
    const generation = ++this.archiveCoverGeneration;
    this.galleryArtworkId = id;
    this.galleryChoices = [];
    this.gallerySelectionReady = false;
    this.archiveCoverPreview = '';
    this.archiveCoverDigest = '';
    this.archiveCoverError = '';
    if (!id) return;
    try {
      const cover = await api.artworkImage(id);
      if (!cover) throw new Error('artwork_image_missing');
      const digest = await auctionImageDigest(cover);
      if (generation !== this.archiveCoverGeneration) return;
      this.archiveCoverPreview = cover;
      this.archiveCoverDigest = digest;
    } catch (error) {
      if (generation === this.archiveCoverGeneration) this.archiveCoverError = this.message(error);
    }
  }

  canSyncArchiveArtwork(auction: AuctionSummary): boolean {
    return this.online.canPublish && !this.busy && !this.online.pendingChange && !!this.galleryArtwork?.image_path
      && this.gallerySelectionReady && !!this.archiveCoverDigest && !this.publishedDirty
      && this.online.tenantId === auction.tenantId && this.selected?.auctionId === auction.auctionId
      && this.selected.version === auction.version && auction.bidCount + auction.cancelledBidCount === 0
      && auction.state !== 'cancelled' && auction.state !== 'unknown';
  }

  async syncArchiveArtwork(auction: AuctionSummary): Promise<void> {
    const artwork = this.galleryArtwork;
    if (!artwork || !this.canSyncArchiveArtwork(auction)) return;
    const coverDigest = this.archiveCoverDigest;
    const choices = this.galleryChoices.map(choice => ({ ...choice }));
    const ids = choices.map(choice => choice.id);
    const tenant = auction.tenantId;
    const session={revision:this.online.sessionRevision,tenantId:tenant};
    await this.run(async () => {
      const context=await this.online.gallerySessionContext(tenant,session.revision);
      const archiveTitleEn = publicAuctionTitleEn(artwork.title_en);
      if (archiveTitleEn && auction.titleEn === undefined) throw new Error('english_title_unavailable');
      const titleEn = auction.titleEn !== undefined && auction.titleEn !== archiveTitleEn ? archiveTitleEn : undefined;
      const initialPhotos = await api.listArtworkGallery(artwork.id);
      if (ids.some(id => !auctionGallerySelection(artwork, initialPhotos).includes(id))) throw new Error('review_changed');
      const fingerprint = auctionGalleryFingerprint(ids, initialPhotos);
      const unchanged = () => this.online.sessionRevision === session.revision && this.online.tenantId === tenant && this.online.canPublish && !this.online.pendingChange
        && this.selected?.auctionId === auction.auctionId && this.selected.version === auction.version
        && this.galleryArtwork?.id === artwork.id && this.galleryArtwork.updated_at === artwork.updated_at
        && this.archiveCoverDigest === coverDigest && JSON.stringify(this.galleryChoices) === JSON.stringify(choices);
      if (!unchanged()) throw new Error('review_changed');
      const prompt = this.tr('Sostituire la copertina e le fotografie pubblicate con questa selezione su tutti i canali dell’asta?')
        + `\n${auction.title} · ${artwork.code} · ${artwork.title}`
        + `\n${this.tr('Fotografie aggiuntive')}: ${choices.length}`
        + (auction.titleEn !== undefined ? `\n${this.tr('Titolo pubblico in inglese')}: ${archiveTitleEn ?? '—'}` : '');
      if (!(await confirmed(prompt))) return;
      if (!unchanged()) throw new Error('review_changed');
      try {
        this.archiveSyncProgress = this.tr('Caricamento della copertina…');
        const main = await this.online.uploadCover(artwork.id, tenant, coverDigest, context);
        if (!unchanged()) throw new Error('review_changed');
        this.archiveSyncProgress = this.tr('Caricamento delle fotografie…');
        const gallery = await this.online.uploadGallery(artwork.id, choices, tenant, main, context);
        const freshPhotos = await api.listArtworkGallery(artwork.id);
        if (!unchanged() || auctionGalleryFingerprint(ids, freshPhotos) !== fingerprint) throw new Error('review_changed');
        this.archiveSyncProgress = this.tr('Verifica dell’aggiornamento online…');
        const body = archiveGalleryEditBody(auction.version, main, gallery, titleEn);
        const result = await this.online.changeAuction(auction.auctionId, 'gallery/edit', body,context.nativeRevision,context.accountBinding);
        await this.finishChange(result, auction.auctionId,'gallery/edit',session);
        if (this.publishedPanelOpen && this.selected?.auctionId === auction.auctionId) await this.loadPublishedGallery(this.selected);
        this.notice = this.tr('Asta aggiornata dall’archivio.');
      } finally {
        this.archiveSyncProgress = '';
      }
    });
  }

  private clearPublishedGallery():void {
    this.publishedGeneration++; this.publishedOriginal=null; this.publishedImages=[]; this.publishedPreviews={};
    this.publishedLoading=false; this.publishedError='';
  }

  onPublishedGalleryToggle(event:Event, auction:AuctionSummary):void {
    if (this.selected?.auctionId !== auction.auctionId || this.online.tenantId !== auction.tenantId) return;
    this.publishedPanelOpen=(event.target as HTMLDetailsElement).open;
    if (this.publishedPanelOpen) void this.loadPublishedGallery(auction);
    else this.clearPublishedGallery();
  }

  async loadPublishedGallery(auction:AuctionSummary):Promise<void> {
    const generation = ++this.publishedGeneration, tenant=auction.tenantId;
    this.publishedOriginal=null; this.publishedImages=[]; this.publishedPreviews={}; this.publishedError=''; this.publishedLoading=true;
    try {
      const gallery=await this.online.publishedGallery(auction.auctionId);
      if (this.online.tenantId !== tenant || this.selected?.auctionId !== auction.auctionId || generation !== this.publishedGeneration) return;
      if (gallery.version !== this.selected.version) throw new Error('stale_auction');
      const previews:Record<string,string>={};
      // Fetch sequentially to bound memory and pressure on the authenticated endpoint.
      for (const id of gallery.images) {
        previews[id]=await this.online.publishedImage(auction.auctionId,id,gallery.nativeRevision,gallery.accountBinding);
        if (this.online.tenantId !== tenant || this.selected?.auctionId !== auction.auctionId || generation !== this.publishedGeneration) return;
      }
      this.publishedOriginal=gallery; this.publishedImages=[...gallery.images]; this.publishedPreviews=previews;
    } catch (error) { if (generation === this.publishedGeneration) this.publishedError=this.message(error); }
    finally { if (generation === this.publishedGeneration) this.publishedLoading=false; }
  }

  publishedMakeCover(id:string):void {
    if (!this.publishedImages.includes(id)) return;
    this.publishedImages=[id,...this.publishedImages.filter(image=>image!==id)];
  }
  publishedRemove(id:string):void {
    if (this.publishedImages[0]===id) return;
    this.publishedImages=this.publishedImages.filter(image=>image!==id);
  }

  async savePublishedGallery(auction:AuctionSummary):Promise<void> {
    const gallery=this.publishedOriginal, images=[...this.publishedImages], tenant=this.online.tenantId;
    const session={ revision:this.online.sessionRevision, tenantId:tenant };
    if (!gallery || !this.publishedDirty || !tenant || tenant!==auction.tenantId || this.online.pendingChange || auction.bidCount + auction.cancelledBidCount > 0) return;
    try {
      const body=galleryEditBody(gallery,auction.auctionId,images[0],images.slice(1));
      const removed=gallery.images.length-images.length;
      const prompt=this.tr('Confermi le modifiche alle fotografie online? Le offerte e il risultato dell’asta non cambiano.')
        + `\n${auction.title} · ${this.tr('Fotografie rimosse')}: ${removed}`;
      if (!(await confirmed(prompt))) return;
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.online.tenantId!==tenant || this.selected?.auctionId!==auction.auctionId || this.selected.version!==gallery.version
          || this.publishedOriginal!==gallery || JSON.stringify(this.publishedImages)!==JSON.stringify(images)) throw new Error('stale_auction');
      await this.run(async()=>{
        const result=await this.online.changeAuction(auction.auctionId,'gallery/edit',body,gallery.nativeRevision,gallery.accountBinding);
        await this.finishChange(result,auction.auctionId,'gallery/edit',session);
        if (this.selected?.auctionId===auction.auctionId) await this.loadPublishedGallery(this.selected);
        this.notice=this.tr('Fotografie online aggiornate.');
      });
    } catch (error) { this.error=this.message(error); }
  }
  bids: AuctionBid[] = [];
  loaded = false;
  busy = false;
  paymentRefreshRequired = false;
  error = '';
  notice = '';
  consistency: 'consistent' | 'mismatch' | 'unknown' = 'unknown';
  participants: AuctionParticipant[] = [];
  contactsAvailable = true;
  participantsError = '';
  terms: AuctionTermsView | null = null;
  policy: EmailPolicy | null = null;
  policyError = '';
  blockEmailValue = '';
  blockReasonValue = '';
  excludeLeading = false;
  excludeBlocked = true;
  copyMessage = '';
  /** When the detail was last read from the server (ISO), shown as "Ultimo aggiornamento". */
  loadedAt = '';
  cancelling: { bid: AuctionBid; reason: CancelReason; note: string; blockEmail: boolean; key: string; operation: Operation | null } | null = null;
  editing: EditingAuction | null = null;
  closing: {auctionId:string; version:number; message:string; removeFromSite:boolean} | null = null;
  readonly reasons = CANCEL_REASONS;

  constructor(readonly online: AuctionOnlineService) {}

  tr(label: string): string { return translate(label, this.language); }
  stateLabel(state: AuctionState): string { return STATE_LABELS[state] ?? STATE_LABELS.unknown; }
  euro(cents: number, currency: AuctionCurrency = 'EUR'): string {
    return formatAuctionAmount(cents, currency, this.language);
  }

  async ngOnInit(): Promise<void> {
    this.observedSessionRevision=this.online.sessionRevision;
    this.sessionSubscription=this.online.sessionChanges.subscribe(()=>{
      if (this.observedSessionRevision===this.online.sessionRevision) return;
      this.observedSessionRevision=this.online.sessionRevision;
      this.publishedPanelOpen=false; this.clearPublishedGallery();
      this.savedBidsRequest++; this.savedBids=null; this.savedBidsError='';
      this.analyticsRequest++; this.analytics=null; this.analyticsLoading=false; this.analyticsError='';
      this.telegramRequest++; this.telegramStatus=null; this.telegramLink=null; this.telegramBusy=false; this.telegramError='';
      this.resetPage(); this.videoRefreshRequired=false;
      this.auctions=[]; this.selected=null; this.bids=[]; this.participants=[]; this.terms=null; this.policy=null; this.loaded=false;
    });
    try {this.studioAuctions=await invoke<StudioAuction[]>('list_studio_auctions');}
    catch {this.error=this.tr('Impossibile leggere lo storico aste importato.');}
    this.detailTimer = setInterval(() => {
      if (this.selected && this.online.status.signedIn && !this.busy && !this.editing && !this.cancelling)
        void this.refreshDetail();
    }, 60_000);
    await this.online.refreshStatus();
    if (this.online.status.signedIn) await this.run(async () => { await this.online.loadTenants(); await this.loadAuctions(); });
  }

  ngOnDestroy(): void {
    if (this.detailTimer) clearInterval(this.detailTimer);
    this.sessionSubscription?.unsubscribe(); this.publishedPanelOpen=false; this.clearPublishedGallery();
    void this.selectGalleryArtwork('');
  }

  private message(error: unknown): string {
    const taken = onlineAccountTakenText(error, key => this.tr(key));
    if (taken) return taken;
    const code = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown';
    return this.tr(ERROR_LABELS[code] ?? 'Operazione non riuscita.');
  }

  private async run(task: () => Promise<void>): Promise<void> {
    this.busy = true; this.error = '';
    try { await task(); }
    catch (error) {
      this.error = this.message(error);
      // Never log bidder data: only the error code reaches the console.
      if (error instanceof Error && error.message === 'sign_in_required') await this.online.refreshStatus();
    } finally { this.busy = false; }
  }

  async signIn(): Promise<void> {
    this.error = ''; this.notice = this.tr('Si apre il browser per l’accesso Repertica…');
    try {
      await this.online.signIn();
      this.notice = this.online.status.signedIn ? this.tr('Accesso effettuato.') : '';
      if (this.online.status.signedIn) await this.run(() => this.loadAuctions());
    } catch (error) { this.notice = ''; this.error = this.message(error); }
  }

  async signOut(): Promise<void> {
    try { await this.online.signOut(); }
    catch (error) { this.error=this.message(error); return; }
    this.publishedPanelOpen=false; this.clearPublishedGallery();
    void this.selectGalleryArtwork(''); this.referenceArtworkId='';
    this.auctions = []; this.selected = null; this.bids = []; this.cancelling = null; this.loaded = false;
    this.participants = []; this.terms = null; this.policy = null;
    this.editing = null;
    this.resetPage();
    this.notice = this.tr('Sei uscito: il collegamento è stato chiuso su questo computer.');
  }

  async openSavedBids(a:AuctionSummary):Promise<void> {
    const request=++this.savedBidsRequest;
    this.savedBids=null; this.savedBidsError='';
    try {
      const bids=await this.online.savedBids(a.tenantId,a.auctionId);
      if (request!==this.savedBidsRequest) return;
      this.savedBids=bids; this.savedBidsCurrency=a.currency;
      if (!this.savedBids) this.savedBidsError=this.tr('Non esiste ancora una copia locale delle offerte per questa asta.');
    } catch { if (request===this.savedBidsRequest) this.savedBidsError=this.tr('Impossibile leggere le offerte salvate.'); }
  }

  async pickTenant(id: string): Promise<void> {
    this.resetPage();
    this.telegramRequest++; this.telegramStatus=null; this.telegramLink=null; this.telegramBusy=false; this.telegramError='';
    this.publishedPanelOpen=false; this.clearPublishedGallery();
    void this.selectGalleryArtwork(''); this.referenceArtworkId='';
    this.online.tenantId = id; this.selected = null; this.bids = []; this.cancelling = null; this.editing = null;
    await this.run(() => this.loadAuctions());
  }

  async reload(): Promise<void> { await this.run(() => this.loadAuctions()); }

  private async loadAuctions(): Promise<void> {
    if (!this.online.tenantId) { this.auctions = []; this.loaded = true; return; }
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    const auctions=await this.online.loadAuctions();
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.status.signedIn);
    this.auctions = auctions;
    this.loaded = true;
    const keep = this.selected && this.auctions.find(a => a.auctionId === this.selected!.auctionId);
    if (keep) await this.loadBids(keep); else { this.selected = null; this.bids = []; }
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.status.signedIn);
    this.paymentRefreshRequired = false;
    this.notice = this.tr('Aggiornato dal server alle') + ' ' + new Date().toLocaleTimeString(this.language);
  }

  private async loadBids(auction: AuctionSummary): Promise<void> {
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    if (session.tenantId!==auction.tenantId || !this.online.status.signedIn) throw new Error('tenant_changed');
    const changed=this.selected?.auctionId!==auction.auctionId;
    if (changed) { this.clearPublishedGallery(); void this.selectGalleryArtwork(''); this.referenceArtworkId=''; this.closing=null; this.videoValue=auction.video?.url ?? ''; this.videoRefreshRequired=false;
      this.publicInfo=null; this.deliveryDraft=null; this.publicInfoError=''; this.analyticsRequest++; this.analytics=null; this.analyticsLoading=false; this.analyticsError=''; }
    this.selected = auction;
    if (changed && this.publishedPanelOpen) void this.loadPublishedGallery(auction);
    const bids=await this.online.manager.loadBids(auction.auctionId);
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.status.signedIn);
    if (this.selected?.auctionId!==auction.auctionId) throw new Error('tenant_changed');
    this.bids = bids;
    this.consistency = leadingConsistency(auction, this.bids);
    this.loadedAt = new Date().toISOString();
    await this.loadExtras(auction,session);
  }

  /** Participants, terms and the e-mail blocks: a failure here never hides the bids, it is shown in its own section. */
  private async loadExtras(auction: AuctionSummary, session:GallerySession = {revision:this.online.sessionRevision,tenantId:this.online.tenantId}): Promise<void> {
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.status.signedIn);
    if (session.tenantId !== auction.tenantId) throw new Error('tenant_changed');
    const id = auction.auctionId, manager = this.online.manager;
    const [people, terms, policy] = await Promise.allSettled([manager.loadParticipants(id), manager.loadTerms(id), manager.loadEmailPolicy()]);
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.status.signedIn);
    if (this.selected?.auctionId !== id) return; // the artist moved to another auction meanwhile
    if (people.status === 'fulfilled') { this.participants = people.value.participants; this.contactsAvailable = people.value.contactsAvailable; this.participantsError = ''; }
    else { this.participants = []; this.contactsAvailable = true; this.participantsError = this.message(people.reason); }
    this.terms = terms.status === 'fulfilled' ? terms.value : null;
    if (policy.status === 'fulfilled') { this.policy = policy.value; this.policyError = ''; }
    else { this.policy = null; this.policyError = this.message(policy.reason); }
    for (const result of [people, terms, policy]) {
      if (result.status === 'rejected' && result.reason instanceof Error && result.reason.message === 'sign_in_required') await this.online.refreshStatus();
    }
  }

  closeDetail(): void {
    this.publishedPanelOpen=false; this.clearPublishedGallery();
    this.selected = null; this.bids = []; this.cancelling = null; this.participants = []; this.terms = null; this.policy = null;
    this.editing = null; this.closing=null; this.publicInfo=null; this.deliveryDraft=null;
    void this.selectGalleryArtwork('');
    this.referenceArtworkId = '';
    this.copyMessage = ''; this.policyError = '';
  }

  returnToRegistry(): void {
    this.closeDetail();
    requestAnimationFrame(() => this.registerHeading?.nativeElement.focus());
  }

  async refreshDetail(): Promise<void> { await this.run(async()=>{ await this.loadAuctions();
    if (this.videoRefreshRequired && this.selected) {this.videoValue=this.selected.video?.url ?? ''; this.videoRefreshRequired=false;} }); }

  onTelegramToggle(event:Event):void {if ((event.target as HTMLDetailsElement).open && !this.telegramStatus && !this.telegramBusy) void this.refreshTelegram();}
  async refreshTelegram():Promise<void> {
    const request=++this.telegramRequest;
    this.telegramBusy=true; this.telegramError='';
    try {const status=await this.online.telegramStatus();
      if (request!==this.telegramRequest) return;
      this.telegramStatus=status;
      if (status.linked || status.pending || (this.telegramLink && this.telegramLink.expiresAt<=Date.now())) this.telegramLink=null;
    } catch(error) {if (request===this.telegramRequest) this.telegramError=this.message(error);}
    finally {if (request===this.telegramRequest) this.telegramBusy=false;}
  }
  async startTelegram():Promise<void> {
    if (this.telegramBusy || !this.telegramStatus?.available || this.telegramStatus.linked || this.telegramStatus.pending) return;
    const request=++this.telegramRequest;
    this.telegramBusy=true; this.telegramError='';
    try {const link=await this.online.startTelegramLink(); if (request===this.telegramRequest) this.telegramLink=link;}
    catch(error) {if (request===this.telegramRequest) this.telegramError=this.message(error);}
    finally {if (request===this.telegramRequest) this.telegramBusy=false;}
  }
  async openTelegram():Promise<void> {
    const link=this.telegramLink; if (!link || this.telegramBusy) return;
    try {await this.online.openTelegram(link);} catch(error) {this.telegramError=this.message(error);}
  }
  async confirmTelegram(id:string):Promise<void> {
    if (this.telegramBusy || this.telegramStatus?.pending?.confirmationId!==id) return;
    const request=++this.telegramRequest;
    this.telegramBusy=true; this.telegramError='';
    try {const status=await this.online.confirmTelegramLink(id);
      if (request===this.telegramRequest) {this.telegramStatus=status; this.telegramLink=null; this.notice=this.tr('Chat Telegram collegata.');}
    } catch(error) {if (request===this.telegramRequest) this.telegramError=this.message(error);}
    finally {if (request===this.telegramRequest) this.telegramBusy=false;}
  }
  async disconnectTelegram():Promise<void> {
    const status=this.telegramStatus;
    if (!status || this.telegramBusy) return;
    if (status.linked && !(await confirmed(this.tr('Scollegare Telegram dal tuo account Repertica?')))) return;
    if (this.telegramStatus!==status) return;
    const request=++this.telegramRequest;
    this.telegramBusy=true; this.telegramError='';
    try {const updated=await this.online.disconnectTelegram();
      if (request===this.telegramRequest) {this.telegramStatus=updated; this.telegramLink=null;}
    } catch(error) {if (request===this.telegramRequest) this.telegramError=this.message(error);}
    finally {if (request===this.telegramRequest) this.telegramBusy=false;}
  }

  onAnalyticsToggle(event:Event,auction:AuctionSummary):void {
    if ((event.target as HTMLDetailsElement).open && !this.analytics && !this.analyticsLoading) void this.loadAnalytics(auction);
  }
  changeAnalyticsDays(auction:AuctionSummary,days:AnalyticsDays):void {
    if (![7,30,90].includes(days)) return;
    this.analyticsDays=days; void this.loadAnalytics(auction);
  }
  async loadAnalytics(auction:AuctionSummary):Promise<void> {
    const request=++this.analyticsRequest, days=this.analyticsDays;
    this.analyticsLoading=true; this.analyticsError='';
    try { const data=await this.online.auctionAnalytics(auction,days);
      if (request===this.analyticsRequest && this.selected?.auctionId===auction.auctionId) this.analytics=data;
    } catch(error) { if (request===this.analyticsRequest) this.analyticsError=this.message(error); }
    finally { if (request===this.analyticsRequest) this.analyticsLoading=false; }
  }

  onPublicInfoToggle(event:Event, auction:AuctionSummary):void {
    if ((event.target as HTMLDetailsElement).open && !this.publicInfo && !this.publicInfoLoading) void this.loadPublicInfo(auction);
  }

  async loadPublicInfo(auction:AuctionSummary):Promise<void> {
    if (this.publicInfoLoading || this.online.pendingChange) return;
    if (this.publicInfo && (JSON.stringify(this.deliveryDraft)!==JSON.stringify(this.publicInfo.delivery.draft)
        || JSON.stringify(this.translationDrafts)!==JSON.stringify(this.publicInfo.translations.translations))) {
      if (!(await confirmed(this.tr('Ricaricare i dati? Le modifiche non ancora salvate in queste sezioni andranno perse.')))) return;
    }
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    this.publicInfoLoading=true; this.publicInfoError='';
    try {
      const info=await this.online.publicAuctionDetails(auction.auctionId);
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.selected?.auctionId!==auction.auctionId) return;
      this.publicInfo=info;
      this.deliveryDraft={...info.delivery.draft,countries:[...info.delivery.draft.countries],paymentMethods:[...info.delivery.draft.paymentMethods]};
      this.translationDrafts={it:{...info.translations.translations.it},en:{...info.translations.translations.en},
        es:{...info.translations.translations.es},fr:{...info.translations.translations.fr}};
      const source=info.translations.sourceLanguage?.split('-')[0];
      if (this.translationLanguage===source) this.translationLanguage=PUBLIC_AUCTION_LANGUAGES.find(language=>language!==source) ?? 'en';
    } catch (error) { if (this.selected?.auctionId===auction.auctionId) this.publicInfoError=this.message(error); }
    finally { this.publicInfoLoading=false; }
  }

  async saveDelivery(auction:AuctionSummary):Promise<void> {
    const info=this.publicInfo, draft=this.deliveryDraft;
    if (!info || !draft || this.online.pendingChange || this.selected?.auctionId!==auction.auctionId) return;
    const snapshot=JSON.stringify(draft);
    let body:ReturnType<typeof deliveryEditBody>;
    try { body=deliveryEditBody(info.delivery.revision,draft); }
    catch(error) { this.error=this.message(error); return; }
    if (!(await confirmed(this.tr('Salvare spedizione e contatti sulla pagina pubblica dell’asta?')))) return;
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    await this.run(async()=>{
      if (this.publicInfo!==info || this.selected?.auctionId!==auction.auctionId || JSON.stringify(this.deliveryDraft)!==snapshot) throw new Error('review_changed');
      const result=await this.online.changeAuction(auction.auctionId,'delivery',body,info.nativeRevision,info.accountBinding);
      await this.finishChange(result,auction.auctionId,'delivery',session);
    });
  }

  async saveTranslation(auction:AuctionSummary):Promise<void> {
    const info=this.publicInfo, language=this.translationLanguage, value=this.translationDrafts[language];
    if (!info || this.online.pendingChange || this.selected?.auctionId!==auction.auctionId || info.translations.sourceLanguage?.split('-')[0]===language) return;
    const snapshot=JSON.stringify(value);
    let body:object;
    try { body=translationEditBody(info.translations.revision,language,value); }
    catch(error) { this.error=this.message(error); return; }
    if (!(await confirmed(this.tr('Salvare questa traduzione sulla pagina pubblica dell’asta?')))) return;
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    await this.run(async()=>{
      if (this.publicInfo!==info || this.selected?.auctionId!==auction.auctionId || this.translationLanguage!==language || JSON.stringify(this.translationDrafts[language])!==snapshot) throw new Error('review_changed');
      const result=await this.online.changeAuction(auction.auctionId,'translation',body,info.nativeRevision,info.accountBinding);
      await this.finishChange(result,auction.auctionId,'translation',session);
    });
  }

  async saveVideo(auction:AuctionSummary):Promise<void> {
    if (!this.online.canPublish || this.videoRefreshRequired || this.selected?.auctionId!==auction.auctionId) return;
    const input=this.videoValue, session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    if (!(await confirmed(this.tr('Salvare il video sulla pagina pubblica dell’asta?')))) return;
    await this.run(async()=>{
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.selected?.auctionId!==auction.auctionId || this.videoValue!==input) throw new Error('review_changed');
      let expected:string|null;
      try { expected=await this.online.setAuctionVideo(auction,input); }
      catch(error) {
        const code=typeof error==='string' ? error : error instanceof Error ? error.message : '';
        if (['network_unavailable','invalid_response','change_unconfirmed'].includes(code)) { this.videoRefreshRequired=true; throw new Error('video_change_uncertain'); }
        throw error;
      }
      try { await this.loadAuctions(); } catch { this.videoRefreshRequired=true; throw new Error('video_change_uncertain'); }
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.selected?.auctionId!==auction.auctionId || (this.selected.video?.url ?? null)!==expected) {this.videoRefreshRequired=true; throw new Error('video_change_uncertain');}
      this.videoValue=expected ?? '';
      this.notice=this.tr('Video aggiornato sulla pagina dell’asta.');
    });
  }

  canClose(a: AuctionSummary): boolean {
    return this.online.canPublish && !a.test && (a.state === 'upcoming' || a.state === 'live');
  }

  canEdit(a: AuctionSummary): boolean {
    return !!this.online.selectedTenant?.personalSite && ['upcoming','live','awarded','not_awarded'].includes(a.state);
  }

  canReferenceArtwork(a:AuctionSummary):boolean {
    return this.online.canPublish && (!a.test || (this.online.testCapability === true && a.fictionalTestDeclared === false))
      && a.artworkReferenceBound === false && (a.state === 'upcoming' || a.state === 'live');
  }

  canDeclareFictional(a:AuctionSummary):boolean {
    return canDeclareFictionalTest(a,this.online.tenantId,this.online.canPublish,this.online.testCapability);
  }

  beginEdit(a: AuctionSummary): void {
    const starts = utcToLocalInput(a.startsAt), ends = utcToLocalInput(a.endsAt);
    this.editing = { original:a, title:a.title, description:a.description, startsLocal:starts, endsLocal:ends,
      originalStartsLocal:starts, originalEndsLocal:ends, starting:centsToEuro(a.startingAmount),
      increment:centsToEuro(a.minimumIncrementAmount), reserve:centsToEuro(a.reserveAmount),
      hasBids:a.bidCount + a.cancelledBidCount > 0, hasStarted:Date.parse(a.startsAt) <= Date.now(),
      isClosed:a.state === 'awarded' || a.state === 'not_awarded' };
  }

  private async finishChange(result: { status:number; error:string|null; version:number|null; revision:number|null }, auctionId:string, kind?:string, expectedSession?:GallerySession): Promise<void> {
    const session=expectedSession ?? {revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
    if (result.status !== 200 && result.status !== 201) {
      if (result.status === 401) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      if (result.status === 404 && kind === 'fictional-test') throw new Error('test_auction_unavailable');
      throw new Error(result.error ?? 'service_unavailable');
    }
    const pending=this.online.pendingChange;
    if (!pending || pending.auctionId!==auctionId || pending.tenantId!==session.tenantId) throw new Error('change_unconfirmed');
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
    await this.loadAuctions();
    requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
    if (this.online.pendingChange!==pending) throw new Error('change_unconfirmed');
    const current = this.auctions.find(a => a.auctionId === auctionId);
    if (!current || result.version === null || current.version < result.version) throw new Error('change_unconfirmed');
    if (this.online.pendingChange?.kind === 'artwork-reference' && current.artworkReferenceBound !== true)
      throw new Error('change_unconfirmed');
    if (this.online.pendingChange?.kind === 'fictional-test' && current.fictionalTestDeclared !== true)
      throw new Error('change_unconfirmed');
    if (pending.kind === 'visibility') {
      const expected=JSON.parse(pending.body) as {public:boolean};
      if (!current.publicVisibility || current.publicVisibility.removed || current.publicVisibility.public!==expected.public) {
        if (result.version!==null && current.version>result.version) { this.online.confirmChange(); throw new Error('stale_auction'); }
        throw new Error('change_unconfirmed');
      }
    }
    if (pending.kind === 'close-without-award') {
      const expected=JSON.parse(pending.body) as {removeFromSite?:boolean};
      if (!current.closedWithoutAward || (expected.removeFromSite && current.publicVisibility?.removed!==true)) throw new Error('change_unconfirmed');
    }
    if (this.online.pendingChange?.kind === 'gallery/edit') {
      const expected = JSON.parse(this.online.pendingChange.body) as ReturnType<typeof archiveGalleryEditBody>;
      const gallery = await this.online.publishedGallery(auctionId);
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.online.pendingChange!==pending) throw new Error('change_unconfirmed');
      if (gallery.version !== current.version) throw new Error('change_unconfirmed');
      if (JSON.stringify(gallery.images) !== JSON.stringify([expected.main, ...expected.gallery])
          || (expected.titleEn !== undefined && expected.titleEn !== current.titleEn)) {
        if (current.version > result.version) {
          this.online.confirmChange();
          throw new Error('stale_auction');
        }
        throw new Error('change_unconfirmed');
      }
    }
    if (pending.kind==='delivery' || pending.kind==='translation') {
      const detail=await this.online.publicAuctionDetails(auctionId);
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.online.pendingChange!==pending || result.revision===null) throw new Error('change_unconfirmed');
      let matches=false, actualRevision=0;
      if (pending.kind==='delivery') {
        const request=JSON.parse(pending.body) as {delivery:Record<string,unknown>};
        const expected=parseDeliverySnapshot({...request.delivery,revision:0});
        actualRevision=detail.delivery.revision;
        matches=JSON.stringify(deliveryTerms(expected.draft))===JSON.stringify(deliveryTerms(detail.delivery.draft));
      } else {
        const request=JSON.parse(pending.body) as {translation:{language:PublicAuctionLanguage;title:string;description:string}};
        const expected=request.translation, actual=detail.translations.translations[expected.language];
        actualRevision=detail.translations.revision;
        matches=!!actual && actual.title===expected.title && actual.description===expected.description;
      }
      if (actualRevision<result.revision || !matches) {
        if (actualRevision>result.revision) { this.online.confirmChange(); throw new Error(pending.kind==='delivery' ? 'stale_delivery' : 'stale_artwork_text'); }
        throw new Error('change_unconfirmed');
      }
      if (this.selected?.auctionId===auctionId) {
        this.publicInfo=detail;
        if (pending.kind==='delivery') this.deliveryDraft={...detail.delivery.draft,countries:[...detail.delivery.draft.countries],paymentMethods:[...detail.delivery.draft.paymentMethods]};
        else {
          const request=JSON.parse(pending.body) as {translation:{language:PublicAuctionLanguage}};
          const language=request.translation.language;
          this.translationDrafts[language]={...detail.translations.translations[language]};
        }
      }
    }
    this.online.confirmChange();
    this.editing = null;
    this.notice = this.tr('Operazione confermata dal server.');
  }

  async saveEdit(): Promise<void> {
    const e=this.editing, current=this.selected;
    if (!e || !current || !this.canEdit(current)) return;
    const startsAt=e.startsLocal === e.originalStartsLocal ? Date.parse(e.original.startsAt) : Date.parse(localInputToUtc(e.startsLocal));
    const endsAt=e.endsLocal === e.originalEndsLocal ? Date.parse(e.original.endsAt) : Date.parse(localInputToUtc(e.endsLocal));
    const startingAmount=euroToCents(e.starting), incrementAmount=euroToCents(e.increment);
    const reserveAmount=e.reserve.trim() ? euroToCents(e.reserve) : null;
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || startingAmount === null || incrementAmount === null
        || (e.reserve.trim() && reserveAmount === null)) { this.error=this.tr('Controlla date e importi.'); return; }
    if (!(await confirmed(this.tr('Salvare le modifiche all’asta pubblicata? Saranno visibili sui canali scelti.')))) return;
    if (this.online.tenantId !== e.original.tenantId || this.selected?.auctionId !== e.original.auctionId || this.selected.version !== e.original.version) {
      this.editing=null; this.error=this.tr(ERROR_LABELS['stale_auction']); return;
    }
    const body={ expectedVersion:e.original.version, title:e.title, description:e.description, startsAt, endsAt,
      startingAmount, incrementAmount, reserveAmount };
    await this.run(async () => { const result=await this.online.changeAuction(e.original.auctionId,'edit',body);
      await this.finishChange(result,e.original.auctionId); });
  }

  beginClose(a:AuctionSummary):void {
    if (this.canClose(a)) this.closing={auctionId:a.auctionId,version:a.version,message:'',removeFromSite:false};
  }

  async closeEarly(a: AuctionSummary): Promise<void> {
    const closing=this.closing;
    if (!closing || closing.auctionId!==a.auctionId || !this.canClose(a) || this.online.pendingChange) return;
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    const message=closing.message.trim(), removed=closing.removeFromSite;
    if (message.length>1000 || /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u.test(message)) { this.error=this.tr('Controlla il messaggio agli offerenti.'); return; }
    if (!(await confirmed(this.tr(removed ? 'Chiudere senza vincitore e rimuovere definitivamente l’asta dalle pagine pubbliche?' : 'Chiudere subito l’asta senza aggiudicazione? Le offerte resteranno nello storico e non verrà scelto alcun vincitore.')))) return;
    if (this.online.tenantId !== a.tenantId || this.selected?.auctionId !== a.auctionId || this.selected.version !== closing.version
        || this.closing!==closing || closing.message.trim()!==message || closing.removeFromSite!==removed) { this.error=this.tr(ERROR_LABELS['stale_auction']); return; }
    await this.run(async () => {
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      const context=await this.online.gallerySessionContext(a.tenantId,session.revision);
      const result=await this.online.changeAuction(a.auctionId,'close-without-award',
        { expectedVersion:closing.version, removeFromSite:removed, ...(message ? {message} : {}) },context.nativeRevision,context.accountBinding);
      await this.finishChange(result,a.auctionId,'close-without-award',session); this.closing=null;
    });
  }

  async setVisibility(a:AuctionSummary, makePublic:boolean):Promise<void> {
    if (!this.online.canPublish || this.online.pendingChange || !a.publicVisibility || a.publicVisibility.removed
        || !['awarded','not_awarded'].includes(a.state) || a.publicVisibility.public===makePublic) return;
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    if (!(await confirmed(this.tr(makePublic ? 'Rendere visibile l’asta conclusa sulle pagine pubbliche?' : 'Nascondere l’asta conclusa? Offerte e cronologia resteranno disponibili.')))) return;
    await this.run(async()=>{
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (this.selected?.auctionId!==a.auctionId || this.selected.version!==a.version) throw new Error('stale_auction');
      const context=await this.online.gallerySessionContext(a.tenantId,session.revision);
      const result=await this.online.changeAuction(a.auctionId,'visibility',{expectedVersion:a.version,public:makePublic},context.nativeRevision,context.accountBinding);
      await this.finishChange(result,a.auctionId,'visibility',session);
    });
  }

  async retryPendingChange(): Promise<void> {
    const entry=this.online.pendingChange; if (!entry) return;
    const session={revision:this.online.sessionRevision,tenantId:this.online.tenantId};
    await this.run(async () => { const result=await this.online.retryChange(); await this.finishChange(result,entry.auctionId,entry.kind,session); });
  }

  isUnboundGalleryChange():boolean {
    const entry=this.online.pendingChange;
    return !!entry && isAccountBoundChange(entry.kind) && !entry.accountBinding;
  }

  async discardUnboundGalleryChange():Promise<void> {
    const entry=this.online.pendingChange; if (!entry || !this.isUnboundGalleryChange()) return;
    const prompt=this.tr('Hai verificato l’asta online? Rimuovere questa richiesta elimina solo il promemoria locale: non annulla né modifica ciò che il server potrebbe aver già applicato.');
    if (!(await confirmed(prompt))) return;
    try { this.online.discardUnboundGalleryChange(entry); this.notice=this.tr('Richiesta locale rimossa.'); }
    catch (error) { this.error=this.message(error); }
  }

  async referenceArtwork(auction:AuctionSummary):Promise<void> {
    const artwork=this.artworks.find(work=>work.id===this.referenceArtworkId), tenant=this.online.tenantId;
    if (!artwork || !tenant || tenant!==auction.tenantId || !this.canReferenceArtwork(auction) || this.online.pendingChange) return;
    const reviewed={tenantId:tenant,auctionId:auction.auctionId,version:auction.version,
      artworkId:artwork.id,code:artwork.code,title:artwork.title};
    const question=this.tr('Collegare questa asta all’opera selezionata? Il collegamento non potrà essere modificato dopo la conferma.')
      + `\n${auction.title} · ${reviewed.code} · ${reviewed.title}`;
    if (!(await confirmed(question))) return;
    await this.run(async()=>{
      if (auction.test && !(await this.online.refreshTestCapability())) throw new Error('test_auction_not_authorized');
      const unchanged=()=>referenceReviewIsCurrent(reviewed,{tenantId:this.online.tenantId,
        selectedArtworkId:this.referenceArtworkId,canPublish:this.online.canPublish,testCapability:this.online.testCapability,
        artwork:this.artworks.find(work=>work.id===reviewed.artworkId) ?? null,auction:this.selected});
      if (!unchanged()) throw new Error('stale_auction');
      const identity=await this.online.artworkIdentityForReference(reviewed.artworkId,tenant);
      if (!unchanged()) throw new Error('stale_auction');
      const result=await this.online.changeAuction(auction.auctionId,'artwork-reference',
        artworkReferenceRequest(auction.version,reviewed.artworkId,identity));
      await this.finishChange(result,auction.auctionId);
      this.referenceArtworkId='';
      this.notice=this.tr('Opera collegata all’asta.');
    });
  }

  async declareFictional(auction:AuctionSummary):Promise<void> {
    if (!this.canDeclareFictional(auction) || this.online.pendingChange) return;
    const tenant=auction.tenantId, id=auction.auctionId, version=auction.version, title=auction.title;
    const prompt=this.tr('Confermi che questa prova è interamente fittizia e non rappresenta alcuna opera reale? La dichiarazione è definitiva.') + `\n${title}`;
    if (!(await confirmed(prompt))) return;
    await this.run(async()=>{
      if (!(await this.online.refreshTestCapability())) throw new Error('test_auction_not_authorized');
      await this.loadAuctions();
      const current=this.selected;
      if (!current || current.auctionId!==id || current.tenantId!==tenant || current.version!==version
          || current.title!==title || !this.canDeclareFictional(current)) throw new Error('stale_auction');
      const result=await this.online.changeAuction(id,'fictional-test',fictionalTestRequest(version));
      await this.finishChange(result,id,'fictional-test');
      this.notice=this.tr('Prova fittizia dichiarata.');
    });
  }

  async addGallery(auction:AuctionSummary):Promise<void> {
    const artwork=this.artworks.find(work=>work.id===this.galleryArtworkId), tenant=this.online.tenantId;
    if (!artwork || !tenant || tenant!==auction.tenantId || !this.online.canPublish || this.online.pendingChange) return;
    const session={revision:this.online.sessionRevision,tenantId:tenant};
    this.error='';
    try {
      const context=await this.online.gallerySessionContext(tenant,session.revision);
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      const photos=await api.listArtworkGallery(artwork.id), available=auctionGallerySelection(artwork,photos), choices=this.galleryChoices.map(choice=>({...choice})), ids=choices.map(choice=>choice.id);
      if(ids.some(id=>!available.includes(id))) throw new Error('review_changed');
      if (!ids.length) { this.error=this.tr('Non ci sono fotografie aggiuntive nell’opera selezionata.'); return; }
      const fingerprint=auctionGalleryFingerprint(ids,photos), cover=artwork.image_path;
      const prompt=this.tr('Aggiungere le fotografie secondarie dell’opera selezionata all’asta? Le immagini già pubblicate e le offerte rimangono invariate.') + `\n${auction.title} · ${artwork.code} · ${artwork.title} (${ids.length})`;
      if (!(await confirmed(prompt))) return;
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      const current=this.artworks.find(work=>work.id===artwork.id), fresh=await api.listArtworkGallery(artwork.id);
      requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
      if (!current || current.image_path!==cover || this.galleryArtworkId!==artwork.id || this.online.tenantId!==tenant
          || this.selected?.auctionId!==auction.auctionId || this.selected.version!==auction.version
          || ids.some(id=>!auctionGallerySelection(current,fresh).includes(id))
          || JSON.stringify(this.galleryChoices)!==JSON.stringify(choices)
          || auctionGalleryFingerprint(ids,fresh)!==fingerprint) throw new Error('stale_auction');
      await this.run(async()=>{
        const uploaded=await this.online.uploadGallery(artwork.id,choices,tenant,undefined,context);
        requireGallerySession(session,{revision:this.online.sessionRevision,tenantId:this.online.tenantId},this.online.canPublish);
        if (this.online.tenantId!==tenant || this.galleryArtworkId!==artwork.id || JSON.stringify(this.galleryChoices)!==JSON.stringify(choices)
            || this.selected?.auctionId!==auction.auctionId || this.selected.version!==auction.version) throw new Error('stale_auction');
        const result=await this.online.changeAuction(auction.auctionId,'gallery',{expectedVersion:auction.version,gallery:uploaded},context.nativeRevision,context.accountBinding);
        await this.finishChange(result,auction.auctionId,'gallery',session);
        this.notice=this.tr('Fotografie sincronizzate con l’asta.');
      });
    } catch (error) { this.error=this.message(error); }
  }

  /** Participants shown in the e-mail list, after the two filters of the Gestionale. */
  get emailList(): string {
    return this.participants
      .filter(p => !(this.excludeLeading && p.isLeading) && !(this.excludeBlocked && p.status === 'blocked'))
      .map(p => p.email).join(', ');
  }

  /** The last bid received (valid ones only), by server time. */
  get latestBid(): AuctionBid | null {
    const valid = this.bids.filter(b => b.state === 'valid');
    return valid.length ? valid[valid.length - 1] : null;
  }

  get winnerBid(): AuctionBid | null {
    const winner = this.selected?.winnerBidId;
    return winner ? this.bids.find(b => b.bidId === winner) ?? null : null;
  }

  /** Offered only for an awarded auction whose winner's address the server could read. */
  get winnerMail(): WinnerMailDraft | null {
    const bid = this.winnerBid, auction = this.selected;
    if (!bid?.bidderEmail || !auction || auction.state !== 'awarded' || auction.winningAmount === null) return null;
    try { return winnerMailDraft({ email: bid.bidderEmail, name: bid.bidderName, title: auction.title, amountCents: auction.winningAmount, currency: auction.currency }); }
    catch { return null; }
  }

  // Only changed fields are sent; translations managed on the site are not replaced inadvertently.
  pageForm:ArtistPageForm | null = null;
  private pageOriginal:ArtistPageForm | null = null;
  pageLocalized=false;
  pagePendingReview:readonly string[]=[];
  pageReviewed:string[]=[];
  pageRefreshRequired=false;
  pageName = ''; pagePublished = false; pageSlug = ''; pageLoading = false; pageError = '';
  private pageVersion = 0;
  private resetPage(): void { this.pageVersion++; this.pageForm = null; this.pageOriginal=null; this.pageLocalized=false; this.pagePendingReview=[]; this.pageReviewed=[]; this.pageRefreshRequired=false; this.pageName = ''; this.pageSlug = ''; this.pagePublished = false; this.pageError = ''; this.pageLoading = false; }
  get publicPageAddress(): string { const paths:Record<string,string>={it:'it/artisti',en:'en/artists',es:'es/artistas',fr:'fr/artistes'}; const path = `/${paths[this.language] ?? paths['en']}/${this.pageSlug}`; return this.online.status.development ? path : PUBLIC_AUCTIONS_ORIGIN + path; }
  onPageToggle(event: Event): void {
    if ((event.target as HTMLDetailsElement).open && !this.pageForm && !this.pageLoading) void this.loadPage();
  }
  private applyProfile(profile: ArtistProfile): void {
    this.pageName = profile.name; this.pagePublished = profile.published; this.pageSlug = profile.slug;
    this.pageLocalized=profile.localizedProfile; this.pagePendingReview=profile.pendingReview; this.pageReviewed=[];
    const form:ArtistPageForm = { tagline:profile.tagline ?? '', city:profile.city ?? '', bioIt:profile.bioIt ?? '', bioEn:profile.bioEn ?? '',
      bioEs:profile.bioEs ?? '', bioFr:profile.bioFr ?? '', bioOriginal:profile.bioOriginal ?? '', bioLanguage:profile.bioLanguage ?? '',
      taglineLanguage:profile.taglineLanguage ?? '', taglineIt:profile.taglineIt ?? '', taglineEn:profile.taglineEn ?? '',
      taglineEs:profile.taglineEs ?? '', taglineFr:profile.taglineFr ?? '', emailLanguage:profile.emailLanguageOverride ?? '',
      videoUrl:profile.videoUrl ?? '', links:profile.links.map(l => ({label:l.label,url:l.url})) };
    this.pageOriginal={...form,links:form.links.map(link=>({...link}))}; this.pageForm=form;
  }
  async loadPage(): Promise<void> {
    const tenant = this.online.tenantId, version = ++this.pageVersion;
    if (!tenant) return;
    this.pageLoading = true; this.pageError = '';
    try { const profile = await this.online.manager.loadProfile(); if (version === this.pageVersion && tenant === this.online.tenantId) {this.applyProfile(profile); this.pageRefreshRequired=false;} }
    catch (error) { if (version === this.pageVersion && tenant === this.online.tenantId) this.pageError = this.message(error); }
    finally { if (version === this.pageVersion) this.pageLoading = false; }
  }
  async reloadPage():Promise<void> {
    if (this.pageForm && (JSON.stringify(this.pageForm)!==JSON.stringify(this.pageOriginal) || this.pageReviewed.length)) {
      if (!(await confirmed(this.tr('Ricaricare la pagina artista? Le modifiche non salvate andranno perse.')))) return;
    }
    await this.loadPage();
  }
  addPageLink(): void { if (this.pageForm && this.pageForm.links.length < 10) this.pageForm.links.push({ label: '', url: '' }); }
  removePageLink(index: number): void { this.pageForm?.links.splice(index, 1); }
  toggleReviewed(field:string, checked:boolean):void {
    if (!this.pagePendingReview.includes(field)) return;
    this.pageReviewed=checked ? [...new Set([...this.pageReviewed,field])] : this.pageReviewed.filter(value=>value!==field);
  }
  async savePage(): Promise<void> {
    const form = this.pageForm, original=this.pageOriginal, tenant = this.online.tenantId, version = this.pageVersion;
    if (!form || !original || !tenant || this.pageRefreshRequired) return;
    const changed:Record<string,unknown>={};
    const keys: (keyof Omit<ArtistPageForm,'links'>)[] = ['tagline','city','bioIt','bioEn',
      ...(this.pageLocalized ? ['bioEs','bioFr','bioOriginal','bioLanguage','taglineLanguage','taglineIt','taglineEn','taglineEs','taglineFr','emailLanguage','videoUrl'] as const : [])];
    for (const key of keys) if (form[key]!==original[key]) changed[key]=form[key] || null;
    if (JSON.stringify(form.links)!==JSON.stringify(original.links)) changed['links']=form.links.map(link=>({...link}));
    if (this.pageReviewed.length) changed['reviewedTranslations']=[...this.pageReviewed];
    if (!Object.keys(changed).length) { this.notice=this.tr('Nessuna modifica da salvare.'); return; }
    const snapshot=JSON.stringify(form), reviewedSnapshot=JSON.stringify(this.pageReviewed), sessionRevision=this.online.sessionRevision;
    await this.run(async () => {
      if (tenant !== this.online.tenantId || version !== this.pageVersion || JSON.stringify(this.pageForm)!==snapshot) return;
      let outcome;
      try {
        const context=await this.online.accountSessionContext(tenant,sessionRevision);
        if (tenant!==this.online.tenantId || version!==this.pageVersion || JSON.stringify(this.pageForm)!==snapshot) return;
        outcome = await this.online.manager.saveProfile(changed as ProfileFields,context);
      }
      catch (error) {
        if (tenant === this.online.tenantId && version === this.pageVersion) {
          const code=typeof error==='string' ? error : error instanceof Error ? error.message : '';
          if (['network_unavailable','invalid_response','profile_change_unconfirmed'].includes(code)) {
            this.pageRefreshRequired=true; this.pageError=this.tr(ERROR_LABELS['profile_change_unconfirmed']);
          } else this.pageError=this.message(error);
        }
        return;
      }
      if (tenant !== this.online.tenantId || version !== this.pageVersion) return;
      if (outcome.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      if (!outcome.ok || !outcome.profile) { this.pageError = this.message(new Error(outcome.code ?? 'unknown')); return; }
      const laterForm=this.pageForm, laterReviewed=[...this.pageReviewed];
      const editedDuringSave=JSON.stringify(laterForm)!==snapshot || JSON.stringify(laterReviewed)!==reviewedSnapshot;
      this.pageError = '';
      this.applyProfile(outcome.profile);
      if (editedDuringSave && laterForm) {
        this.pageForm=laterForm; this.pageReviewed=laterReviewed.filter(field=>this.pagePendingReview.includes(field));
        this.notice=this.tr('Pagina salvata. Le modifiche successive non sono ancora state salvate.');
      } else this.notice = this.tr('Pagina salvata.');
    });
  }

  /** Removes a test auction from every page, after confirmation; the server refuses anything that is not a test auction. */
  async removeTest(): Promise<void> {
    const auction = this.selected, tenant = this.online.tenantId;
    if (!auction?.test || !tenant || auction.tenantId !== tenant) return;
    if (!(await confirmed(this.tr('Eliminare questa asta di prova? Sparisce da ogni pagina e non accetta più offerte. L’operazione non si annulla.')))) return;
    if (this.online.tenantId !== tenant || this.selected?.auctionId !== auction.auctionId || !this.selected.test) return;
    await this.run(async () => {
      const outcome = await this.online.manager.removeTestAuction(auction.auctionId);
      if (outcome.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      if (!outcome.ok) throw new Error(outcome.code ?? 'unknown');
      this.closeDetail();
      await this.loadAuctions();
      this.notice = this.tr('Asta di prova eliminata.');
    });
  }

  /** "3 giorni" / "36 ore": the window the artist chose, in the interface language. */
  paymentWindow(hours: number): string {
    if (hours % 24 === 0) { const days = hours / 24; return days + ' ' + this.tr(days === 1 ? 'giorno' : 'giorni'); }
    return hours + ' ' + this.tr('ore');
  }

  paymentStatusLabel(payment: PaymentView): string {
    if (payment.status === 'paid') return this.tr('Pagato');
    if (payment.status === 'overdue') return this.tr('Termine scaduto, pagamento non registrato');
    return this.tr('In attesa del pagamento');
  }

  /** The artist records what happened with the winner's payment; the server applies the choice made at publication. */
  async recordPayment(outcome: 'paid' | 'unpaid'): Promise<void> {
    const auction = this.selected, tenant = this.online.tenantId;
    if (!auction?.payment || !auction.winnerBidId || !tenant || auction.tenantId !== tenant || this.paymentRefreshRequired) return;
    const question = outcome === 'paid' ? 'Confermi che il vincitore ha pagato?'
      : auction.payment.ifUnpaid === 'cancel_sale' ? 'Confermi che il vincitore non ha pagato? La vendita viene annullata.'
        : 'Confermi che il vincitore non ha pagato? Le sue offerte vengono annullate e vince il secondo miglior offerente, che riceve la tua email di vittoria.';
    if (!(await confirmed(this.tr(question)))) return;
    if (this.online.tenantId !== tenant || this.selected?.auctionId !== auction.auctionId
        || this.selected.winnerBidId !== auction.winnerBidId || this.selected.payment?.round !== auction.payment.round) return;
    await this.run(async () => {
      let record;
      try { record = await this.online.manager.recordPayment(auction, outcome); }
      catch {
        // The server might have committed despite a lost response. Block another
        // action until fresh auction data has been obtained.
        this.paymentRefreshRequired = true;
        if (this.online.tenantId === tenant) {
          try { await this.loadAuctions(); } catch { /* Leave actions disabled until an explicit refresh succeeds. */ }
        }
        this.error = this.tr('Esito del pagamento non confermato. Aggiorna e controlla lo stato prima di riprovare.');
        return;
      }
      if (record.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      if (!record.ok) throw new Error(record.code ?? 'unknown');
      await this.loadAuctions();
      const notices: Record<string, string> = { paid: 'Pagamento registrato.',
        passed_to_next_bidder: 'Offerte del vincitore annullate: ora vince il secondo miglior offerente, che riceve la tua email di vittoria.',
        no_next_bidder: 'Nessun altro offerente valido ha raggiunto il prezzo di riserva: l’asta resta senza vincitore.',
        sale_cancelled: 'Vendita annullata.' };
      this.notice = this.tr(notices[record.result ?? ''] ?? 'Fatto.');
    });
  }

  writeToWinner(): void {
    const draft = this.winnerMail;
    if (draft) this.composeToWinner.emit(draft);
  }

  async openManagement(): Promise<void> {
    await this.run(() => this.online.openManagement());
  }

  customWinner(terms: AuctionTermsView): { subject: string; body: string } | null {
    return terms.winner.mode === 'custom_email' && !terms.winner.automatic ? { subject: terms.winner.subject, body: terms.winner.body } : null;
  }

  publicAddress(auction: AuctionSummary, lang: 'it' | 'en' | 'es' | 'fr'): string {
    return auctionPublicLinks(auction, lang, this.online.status.development)[0]?.url ?? '';
  }

  reperticaLink(auction: AuctionSummary, lang: 'it' | 'en' | 'es' | 'fr'): string {
    return auctionPublicLinks(auction, lang, this.online.status.development).find(link => link.channel === 'repertica')?.url ?? '';
  }
  automaticLink(auction:AuctionSummary):string|null {return automaticAuctionLink(auction,this.online.status.development);}
  async openSharing(auction:AuctionSummary):Promise<void> {
    try {await this.online.openSharing(auction);} catch(error) {this.error=this.message(error);}
  }

  blockReason(reason: string): string {
    return this.tr(REASON_LABELS[reason] ?? (reason === 'manual_block' ? 'Bloccata dall’artista' : reason));
  }

  async copyText(value: string): Promise<void> {
    try { await navigator.clipboard.writeText(value); this.copyMessage = this.tr('Copiato negli appunti.'); }
    catch { this.copyMessage = this.tr('Non è stato possibile copiare: seleziona il testo e copialo a mano.'); }
  }
  async copyEmails(): Promise<void> {
    const list = this.emailList;
    if (!list) return;
    try { await navigator.clipboard.writeText(list); this.copyMessage = this.tr('Elenco copiato negli appunti.'); }
    catch { this.copyMessage = this.tr('Non è stato possibile copiare: seleziona il testo e copialo a mano.'); }
  }

  async blockAddress(): Promise<void> {
    const email = this.blockEmailValue.trim();
    if (!email) return;
    if (!(await confirmed(this.tr('Bloccare questo indirizzo per le tue aste? Non potrà più verificare l’email.')))) return;
    await this.run(async () => {
      const outcome = await this.online.manager.blockEmail(email, this.blockReasonValue);
      if (outcome.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      if (!outcome.ok) throw new Error(outcome.code ?? 'unknown');
      this.blockEmailValue = ''; this.blockReasonValue = '';
      this.notice = this.tr('Email bloccata.');
      if (this.selected) await this.loadExtras(this.selected);
    });
  }

  async removeBlock(id: string): Promise<void> {
    if (!(await confirmed(this.tr('Togliere il blocco a questo indirizzo?')))) return;
    await this.run(async () => {
      const outcome = await this.online.manager.unblockEmail(id);
      if (outcome.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      // A block that is already gone is the state the artist asked for.
      if (!outcome.ok && outcome.code !== 'not_found') throw new Error(outcome.code ?? 'unknown');
      this.notice = this.tr('Blocco rimosso.');
      if (this.selected) await this.loadExtras(this.selected);
    });
  }

  async open(auction: AuctionSummary): Promise<void> {
    this.detailSection = 'overview';
    this.gallerySearch = '';
    this.historicDetail=null;this.cancelling = null; this.copyMessage = ''; this.participants = []; this.terms = null;
    await this.run(() => this.loadBids(auction));
  }

/** Dates in the interface language (Angular's DatePipe would use its default en-US locale). */
  when(value: string | null, style: 'short' | 'medium'): string {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(this.language, { dateStyle: style, timeStyle: style });
  }

  /** Gestionale Opere: moderation is possible while the auction runs and after it closed, never once cancelled. */
  canCancel(bid: AuctionBid): boolean {
    const state = this.selected?.state;
    return bid.state === 'valid' && !!state && state !== 'cancelled' && state !== 'unknown';
  }

  reasonLabel(reason: string | null): string {
    return REASON_LABELS[reason ?? ''] ?? 'Altro motivo';
  }

  askCancel(bid: AuctionBid, block = false): void {
    // A pending request for the same bid is retried as it is (same key and reason).
    if (this.cancelling?.bid.bidId === bid.bidId && this.cancelling.operation) return;
    this.cancelling = { bid, reason: 'suspected_abuse', note: '', blockEmail: block && !!bid.bidderEmail, key: newIdempotencyKey().replace(/^pub-/, 'cancel-'), operation: null };
  }

  async confirmCancel(): Promise<void> {
    const c = this.cancelling, auction = this.selected;
    if (!c || !auction) return;
    const note = c.note.trim();
    if (!this.reasons.includes(c.reason) || note.length > 500) { this.error = this.tr(ERROR_LABELS['invalid_reason']); return; }
    if (!(await confirmed(this.tr('Confermi l’annullamento dell’offerta? L’operazione è registrata dal server.')))) return;
    await this.run(async () => {
      const { outcome, bids } = await this.online.manager.cancelBid(auction.auctionId, c.bid.bidId,
        { reason: c.reason, note, blockEmail: c.blockEmail }, c.key, c.operation ?? undefined);
      if (bids) { this.bids = bids; }
      if (outcome.needsSignIn) { await this.online.refreshStatus(); throw new Error('sign_in_required'); }
      switch (outcome.operation.state) {
        case 'confirmed':
          this.cancelling = null;
          this.auctions = await this.online.loadAuctions();
          this.selected = this.auctions.find(a => a.auctionId === auction.auctionId) ?? auction;
          this.consistency = leadingConsistency(this.selected, this.bids);
          await this.loadExtras(this.selected);
          this.notice = this.tr('Annullamento confermato dal server. Offerta guida e cronologia sono state ricaricate.');
          break;
        case 'rejected':
          this.cancelling = null;
          this.error = this.message(outcome.operation.reason ?? 'unknown');
          break;
        default:
          c.operation = outcome.operation;
          this.notice = this.tr('Conferma in sospeso: la risposta del server non è arrivata. Riprova: verrà usata la stessa richiesta, senza duplicati.');
      }
    });
  }
}
