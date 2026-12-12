import { AuctionGallerySelectorComponent, type GalleryChoice } from './auction-gallery-selector.component';
import { CommonModule } from '@angular/common';
import { Component, ElementRef, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuctionOnlineComponent } from './auction-online.component';
import { AuctionOnlineService } from './auction-online.service';
import type { AuctionSummary } from './auction-contract';
import { auctionPublicLinks, type AuctionPublicLink } from './auction-public-links';
import type { WinnerMailDraft } from './auction-winner-mail';
import { confirmed } from './confirm-dialog';
import type { PendingPublication } from './auction-publications';
import { NOT_SENT, centsToEuro, euroToCents, loadDrafts, loadSavedBankDetails, loadWinnerDefaults, localInputToUtc, removeDraft,
  saveDraft, saveWinnerDefaults, utcToLocalInput, type KeyValueStore, type LocalAuctionDraft } from './auction-drafts';
import { auctionDestination, destinationLabel, destinationSite, validateTestChannel, newAuctionDraft, PAYMENT_DAYS_DEFAULT,
  publicArtworkFrom, publicAuctionTitleEn, reviewRows, type AuctionDestination, type AuctionDraft, type ReviewRow } from './auction-preview';
import { WINNER_PLACEHOLDERS, defaultWinnerEmail, type WinnerMode } from './auction-winner-email';
import type { AppLanguage } from './i18n';
import { translate } from './i18n';
import type { Artwork } from './models';
import { api } from './api';
import { auctionGalleryFingerprint, auctionGallerySelection } from './auction-gallery';
import { publicationRefusal } from './auction-publication-refusals';
import { formatAuctionAmount, isAuctionCurrency, type AuctionCurrency } from './auction-currency';
import { newDeliveryDraft, PAYMENT_METHODS, SHIPPING_REGIONS, type PaymentMethod } from './auction-public-details';
import { newAuctionTranslations, PUBLIC_AUCTION_LANGUAGES, type PublicAuctionLanguage } from './auction-translations';

const ERRORS: Record<string, string> = {
  invalid_english_title: 'Il titolo inglese dell’opera deve contenere al massimo 160 caratteri di testo.',
  artwork_not_available: 'Solo un’opera disponibile può avere un’asta',
  artwork_not_selected: 'Scegli l’opera dell’asta',
  invalid_title: 'Il titolo deve avere almeno 3 caratteri',
  invalid_description: 'La descrizione è troppo lunga (massimo 1500 caratteri)',
  invalid_schedule: 'Date non valide: l’inizio deve essere futuro, la fine successiva e la durata al massimo 7 giorni',
  invalid_amount: 'Inserisci importi validi per prezzo di partenza e rilancio minimo',
  invalid_auction_currency: 'Scegli una valuta supportata.',
  auction_currency_unavailable: 'La valuta scelta non è disponibile per nuove aste. Aggiorna il collegamento e riprova.',
  invalid_delivery: 'Controlla Paesi, stima di spedizione, recapito pubblico e metodi di pagamento.',
  invalid_video: 'Inserisci un link valido a un video YouTube.',
  invalid_translations: 'Controlla i testi tradotti: titolo e descrizione non devono contenere caratteri non validi.',
  payload_too_large: 'I dati sono troppo lunghi',
  artwork_image_missing: 'Serve la fotografia principale dell’opera: aggiungila nell’archivio prima di pubblicare',
  artwork_image_invalid: 'La fotografia principale dell’opera non è leggibile',
  artwork_image_too_large: 'La fotografia principale è troppo grande anche dopo la riduzione',
  image_upload_failed: 'Caricamento della fotografia non riuscito: riprova',
  image_capacity_reached: 'Troppe fotografie in attesa di pubblicazione: riprova più tardi',
  unsupported_image_format: 'Formato della fotografia non supportato',
  invalid_image: 'La fotografia non è valida',
  image_required: 'Serve la fotografia principale dell’opera',
  image_not_found: 'La fotografia caricata è scaduta: pubblica di nuovo',
  gallery_capacity_reached: 'Puoi pubblicare al massimo 20 fotografie aggiuntive per asta.',
  sign_in_required: 'Sessione scaduta: accedi di nuovo.',
  network_unavailable: 'Server non raggiungibile. Controlla la connessione e riprova.',
  invalid_artist_email: 'Inserisci la tua email: riceverà i dati del vincitore',
  invalid_winner_subject: 'L’oggetto dell’email di vittoria deve avere da 3 a 160 caratteri, su una sola riga',
  invalid_winner_body: 'Il messaggio per il vincitore deve avere da 20 a 2500 caratteri',
  invalid_terms: 'Controlla la tua email, il messaggio per il vincitore e il termine di pagamento',
  invalid_payment_days: 'Il termine di pagamento deve essere da 1 a 30 giorni',
  invalid_if_unpaid: 'Scegli che cosa succede se il vincitore non paga',
  test_personal_site_unavailable: 'Le aste di prova possono usare solo Repertica Auctions.',
  test_auction_not_authorized: 'Il tuo account non è abilitato alle aste di prova.',
  test_auction_capability_unavailable: 'Impossibile verificare se il tuo account può creare aste di prova. Riprova.',
  personal_site_unavailable: 'Per pubblicare sul sito personale, seleziona un profilo con sito abilitato.',
  tenant_changed: 'Il profilo è cambiato: rivedi i dati prima di pubblicare.',
  archive_unavailable: 'Impossibile verificare l’opera nell’archivio. Riprova.',
  artwork_mapping_ambiguous: 'Questa opera è collegata a più schede Online. Verifica i collegamenti prima di pubblicare.',
  artwork_not_found: 'L’opera non è più disponibile nell’archivio collegato.',
};
/**
 * Auctions workspace: local drafts of a single artwork, review of exactly what is sent, and (only when the native
 * Auctions connection is available and the artist is signed in) publication and management through artist-v1.
 * Without the connection nothing is ever sent and nothing is presented as published.
 */
@Component({
  selector: 'rp-auctions',
  standalone: true,
  imports: [CommonModule, FormsModule, AuctionOnlineComponent, AuctionGallerySelectorComponent],
  template: `
<div class="auctions">
  <div class="auctions-toolbar">
    <nav class="auctions-nav" [attr.aria-label]="tr('Aste')">
      <button type="button" [attr.aria-pressed]="view === 'registry'" aria-controls="auctions-registry" (click)="view = 'registry'">{{ tr('Registro aste') }}</button>
      <button type="button" [attr.aria-pressed]="view === 'drafts'" aria-controls="auctions-local" (click)="view = 'drafts'">{{ tr('Bozze locali') }} <span *ngIf="drafts.length" class="auctions-count">{{ drafts.length }}</span></button>
    </nav>
    <button type="button" class="primary" *ngIf="!editing" (click)="startNew()" [disabled]="!available.length">{{ tr('+ Nuova bozza') }}</button>
  </div>

  <section class="auctions-card auctions-receipt" aria-labelledby="publication-receipt" *ngIf="confirmedPublication as auction">
    <div class="auctions-row">
      <div>
        <h3 id="publication-receipt" #receiptHeading tabindex="-1">
          {{ tr(auction.test ? 'Asta di prova creata con successo' : 'Asta creata con successo') }}
        </h3>
        <p class="auctions-receipt-title">{{ auction.title }}</p>
      </div>
      <button type="button" (click)="dismissPublicationReceipt()">{{ tr('Chiudi') }}</button>
    </div>
    <ng-container *ngIf="auction.test; else publicReceipt">
      <p class="auctions-muted">{{ tr('Nel browser accedi con lo stesso account, apri questa asta e scegli Apri la tua asta di prova. Il collegamento diretto richiede una sessione privata.') }}</p>
      <button type="button" class="receipt-browser" (click)="openTestManagement()">{{ tr('Apri la gestione delle aste nel browser') }}</button>
    </ng-container>
    <ng-template #publicReceipt>
      <div class="auctions-receipt-links">
        <div class="auctions-receipt-link" *ngFor="let link of publicationLinks(auction); trackBy: publicationLinkChannel">
          <label>
            <span>{{ link.channel === 'personal' ? auction.personalSite?.host : 'Repertica Auctions' }}</span>
            <input #linkField type="text" readonly [value]="link.url" (focus)="linkField.select()">
          </label>
          <button type="button" class="primary" (click)="copyPublicationLink(linkField)"
            [attr.aria-label]="tr(link.channel === 'personal' ? 'Copia link del sito personale' : 'Copia link di Repertica Auctions')">
            {{ tr('Copia link') }}
          </button>
        </div>
      </div>
      <p class="auctions-muted" *ngIf="!publicationLinks(auction).length">{{ tr('Link di condivisione non disponibile.') }}</p>
    </ng-template>
    <p class="auctions-muted" role="status" *ngIf="receiptMessage">{{ receiptMessage }}</p>
  </section>

  <div class="auctions-card auctions-pending" aria-labelledby="auctions-pending" role="region" *ngIf="online.publications.length">
    <h3 id="auctions-pending">{{ tr('Pubblicazioni da confermare') }}</h3>
    <p class="auctions-muted">{{ tr('Il server non ha ancora confermato queste richieste. Riprova: verrà inviata la stessa richiesta, senza duplicare l’asta.') }}</p>
    <ul class="auctions-list">
      <li *ngFor="let p of online.publications">
        <div><strong>{{ p.title }}</strong>
          <span class="auctions-badge">{{ tr(p.operation.state === 'rejected' ? 'Rifiutata dal server' : 'Conferma in sospeso') }}</span>
          <small *ngIf="p.operation.reason">{{ refusal(p.operation.reason) }}</small></div>
        <div>
          <button type="button" *ngIf="p.operation.state !== 'rejected'" (click)="retryPublication(p)" [disabled]="publishing || !online.status.signedIn">{{ tr('Riprova') }}</button>
          <button type="button" class="danger" (click)="forgetPublication(p)" [disabled]="publishing">{{ tr('Rimuovi dall’elenco') }}</button>
        </div>
      </li>
    </ul>
  </div>

  <div id="auctions-registry" [hidden]="view !== 'registry'">
    <rp-auction-online [language]="language" [artworks]="artworks" (composeToWinner)="composeToWinner.emit($event)"></rp-auction-online>
  </div>

  <div id="auctions-local" [hidden]="view !== 'drafts'">
  <section class="auctions-card" aria-labelledby="auctions-drafts" *ngIf="!editing">
    <div class="auctions-row">
      <h3 id="auctions-drafts">{{ tr('Bozze locali') }}</h3>
    </div>
    <p class="auctions-alert" role="alert" *ngIf="error">{{ error }}</p>
    <p class="auctions-feedback" role="status" *ngIf="publishMessage">{{ publishMessage }}</p>
    <div class="auctions-empty" *ngIf="!drafts.length">
      <span class="auctions-empty-icon" aria-hidden="true"></span>
      <p *ngIf="available.length">{{ tr('Le bozze appariranno qui. Restano sul computer.') }}</p>
      <p *ngIf="!available.length">{{ tr('Nessuna opera disponibile: solo le opere disponibili possono avere un’asta.') }}</p>
    </div>
    <ul class="auctions-list" *ngIf="drafts.length">
      <li *ngFor="let d of drafts">
        <div><strong>{{ d.title }}</strong>
          <small>{{ artworkTitle(d.artworkId) }} · {{ tr('aggiornata') }} {{ when(d.updatedAt, 'short') }}</small></div>
        <div>
          <button type="button" (click)="edit(d)">{{ tr('Modifica') }}</button>
          <button type="button" class="danger" (click)="discard(d)">{{ tr('Elimina') }}</button>
        </div>
      </li>
    </ul>
  </section>

  <section class="auctions-card" *ngIf="editing" aria-labelledby="auctions-editor">
    <h3 id="auctions-editor" #draftHeading tabindex="-1">{{ tr('Bozza di asta') }}</h3>
    <div class="auctions-alert" role="alert" *ngIf="error">{{ error }}</div>
    <div class="auctions-form auctions-editor">
      <fieldset class="auctions-payment">
      <legend>{{ tr('Opera e presentazione') }}</legend>
      <label>{{ tr('Opera') }}
        <select [ngModel]="editing.artworkId" (ngModelChange)="pickArtwork($event)" [disabled]="existingDraft(editing.artworkId)">
          <option *ngFor="let a of available" [value]="a.id">{{ a.title }} ({{ a.code }})</option>
        </select></label>
      <label>{{ tr('Titolo pubblico') }}
        <input type="text" maxlength="160" [(ngModel)]="editing.title" (ngModelChange)="reviewed = false">
        <small>{{ tr('L’indirizzo della pagina lo crea il sito a partire dal titolo pubblico.') }}</small></label>
      <label>{{ tr('Descrizione pubblica') }}
        <textarea rows="4" maxlength="1500" [(ngModel)]="editing.description" (ngModelChange)="reviewed = false"></textarea>
        <small>{{ tr('Scrivila apposta: la descrizione privata dell’archivio non viene usata.') }}</small></label>
      <label>{{ tr('Video dell’opera (YouTube, facoltativo)') }}
        <input type="url" maxlength="300" [(ngModel)]="editing.videoUrl" (ngModelChange)="reviewed = false" placeholder="https://www.youtube.com/watch?v=…"></label>
      <details *ngIf="editing.localized as localized" (input)="reviewed = false" (change)="reviewed = false">
        <summary>{{ tr('Lingua originale e traduzioni pubbliche') }}</summary>
        <div class="auctions-form">
          <label>{{ tr('Lingua originale dell’opera') }}
            <select [(ngModel)]="localized.sourceLanguage"><option value="">{{ tr('Non specificata') }}</option>
              <option *ngFor="let language of publicLanguages" [value]="language">{{ languageName(language) }}</option></select>
          </label>
          <p class="auctions-muted">{{ tr('Inserisci solo testi destinati alla pagina pubblica. Le descrizioni private dell’archivio non vengono copiate.') }}</p>
          <ng-container *ngFor="let language of publicLanguages">
            <fieldset class="auctions-payment" *ngIf="localized.sourceLanguage !== language">
              <legend>{{ languageName(language) }}</legend>
              <label>{{ tr('Titolo tradotto (facoltativo)') }}<input type="text" maxlength="160" [(ngModel)]="localized.translations[language].title" [attr.lang]="language"></label>
              <label>{{ tr('Descrizione tradotta (facoltativa)') }}<textarea rows="3" maxlength="1500" [(ngModel)]="localized.translations[language].description" [attr.lang]="language"></textarea></label>
            </fieldset>
          </ng-container>
        </div>
      </details>
      </fieldset>
      <fieldset class="auctions-payment">
      <legend>{{ tr('Calendario e importi') }}</legend>
      <label>{{ tr('Valuta dell’asta') }}
        <select name="auction-currency" [ngModel]="editing.currency ?? 'EUR'" (ngModelChange)="setCurrency($event)">
          <option *ngIf="!online.publicationCurrencies.includes(editing.currency ?? 'EUR')" [value]="editing.currency" disabled>{{ editing.currency }} · {{ tr('non disponibile') }}</option>
          <option *ngFor="let currency of online.publicationCurrencies" [value]="currency">{{ currency }}</option>
        </select>
      </label>
      <p class="auctions-muted">{{ tr('Importi e offerte usano questa valuta per tutta l’asta. Il cambio di valuta non converte gli importi.') }}</p>
      <div class="auctions-two auctions-dates">
        <label>{{ tr('Inizio') }}
          <input type="datetime-local" [ngModel]="startsLocal" (ngModelChange)="startsLocal = $event; reviewed = false"></label>
        <label>{{ tr('Fine') }}
          <input type="datetime-local" [ngModel]="endsLocal" (ngModelChange)="endsLocal = $event; reviewed = false"></label>
      </div>
      <p class="auctions-muted">{{ tr('Gli orari sono nel tuo fuso') }}: {{ timeZone }}. {{ tr('Il server li registra in UTC e decide scadenza e chiusura.') }}</p>
      <div class="auctions-two">
        <label>{{ tr('Prezzo di partenza') }} ({{ editing.currency ?? 'EUR' }})
          <input type="text" inputmode="decimal" [(ngModel)]="startingText" (ngModelChange)="reviewed = false"></label>
        <label>{{ tr('Rilancio minimo') }} ({{ editing.currency ?? 'EUR' }})
          <input type="text" inputmode="decimal" [(ngModel)]="incrementText" (ngModelChange)="reviewed = false"></label>
      </div>
      <div class="auctions-two">
        <label>{{ tr('Prezzo di riserva') }} ({{ editing.currency ?? 'EUR' }}, {{ tr('facoltativo') }})
          <input type="text" inputmode="decimal" [(ngModel)]="reserveText" (ngModelChange)="reviewed = false"></label>
      </div>
      <p class="auctions-muted">{{ tr('Un’offerta negli ultimi 2 minuti prolunga la chiusura di 2 minuti. Sotto il prezzo di riserva l’asta non viene aggiudicata.') }}</p>
      </fieldset>
      <fieldset class="auctions-payment" *ngIf="editing.delivery as delivery" (input)="reviewed = false" (change)="reviewed = false">
        <legend>{{ tr('Spedizione e contatti pubblici') }}</legend>
        <p class="auctions-muted">{{ tr('Questi dati saranno visibili sulla pagina dell’asta. Il pagamento viene concordato direttamente con l’acquirente.') }}</p>
        <label>{{ tr('Spedizione dell’opera') }}
          <select [(ngModel)]="delivery.mode">
            <option value="">{{ tr('Da concordare') }}</option>
            <option value="worldwide">{{ tr('Estero su preventivo') }}</option>
            <option value="countries">{{ tr('Solo Paesi o territori selezionati') }}</option>
            <option value="none">{{ tr('Nessuna spedizione') }}</option>
          </select>
        </label>
        <label *ngIf="delivery.mode === 'countries'">{{ tr('Destinazioni ammesse') }}
          <select multiple size="6" [(ngModel)]="delivery.countries">
            <option *ngFor="let region of shippingRegions" [value]="region.code">{{ region.name }} ({{ region.code }})</option>
          </select>
        </label>
        <label class="auctions-choice" *ngIf="delivery.mode"><input type="checkbox" [(ngModel)]="delivery.pickup"> {{ tr('Accetto il ritiro di persona su accordo') }}</label>
        <div class="auctions-two">
          <label>{{ tr('Paese in cui si trova l’opera') }}
            <select [(ngModel)]="delivery.originCountry"><option value="">{{ tr('Scegli un Paese') }}</option>
              <option *ngFor="let region of shippingRegions" [value]="region.code">{{ region.name }} ({{ region.code }})</option></select>
          </label>
          <label>{{ tr('Città di partenza') }}<input type="text" maxlength="80" [(ngModel)]="delivery.originCity"></label>
        </div>
        <div class="auctions-two" *ngIf="delivery.mode !== 'none'">
          <label>{{ tr('Stima minima spedizione nazionale') }} ({{ editing.currency ?? 'EUR' }})<input type="text" inputmode="decimal" maxlength="28" [(ngModel)]="delivery.estimateMin"></label>
          <label>{{ tr('Stima massima spedizione nazionale') }} ({{ editing.currency ?? 'EUR' }})<input type="text" inputmode="decimal" maxlength="28" [(ngModel)]="delivery.estimateMax"></label>
        </div>
        <label>{{ tr('Recapito pubblico: email o link HTTPS') }}<input type="text" maxlength="512" [(ngModel)]="delivery.contact" placeholder="https://"></label>
        <span>{{ tr('Metodi di pagamento accettati') }}</span>
        <label class="auctions-choice" *ngFor="let method of paymentMethods"><input type="checkbox" [ngModel]="delivery.paymentMethods.includes(method)" (ngModelChange)="togglePaymentMethod(method, $event)"> {{ tr(paymentMethodLabel(method)) }}</label>
        <label>{{ tr('Altri metodi di pagamento (facoltativi)') }}<input type="text" maxlength="160" [(ngModel)]="delivery.otherPaymentMethods" placeholder="Wise, Revolut…"></label>
      </fieldset>
      <fieldset class="auctions-payment">
        <legend>{{ tr('Dove pubblicare') }}</legend>
        <label class="auctions-choice" *ngIf="online.canPublishPersonalSite && editing.test !== true"><input type="radio" name="auction-destination" value="personal"
          [ngModel]="destination" (ngModelChange)="setDestination($event)">
          <span>{{ tr('Solo sito personale') }}</span></label>
        <label class="auctions-choice"><input type="radio" name="auction-destination" value="auctions"
          [ngModel]="destination" (ngModelChange)="setDestination($event)">
          <span>{{ tr('Solo Repertica Auctions') }}</span></label>
        <label class="auctions-choice" *ngIf="online.canPublishPersonalSite && editing.test !== true"><input type="radio" name="auction-destination" value="both"
          [ngModel]="destination" (ngModelChange)="setDestination($event)">
          <span>{{ tr('Sito personale e Repertica Auctions') }}</span></label>
        <p class="auctions-muted" *ngIf="online.testCapability === true && editing.test === true">{{ tr('Le aste di prova possono usare solo Repertica Auctions.') }}</p>
      </fieldset>
      <fieldset class="auctions-payment">
        <legend>{{ tr('Pagamento del vincitore') }}</legend>
        <label>{{ tr('Il vincitore deve pagare entro (giorni dalla chiusura)') }}
          <input type="number" min="1" max="30" step="1" inputmode="numeric" [(ngModel)]="editing.paymentDays" (ngModelChange)="reviewed = false">
          <small>{{ tr('Da 1 a 30 giorni. Lo leggono anche gli offerenti, nel regolamento dell’asta.') }}</small></label>
        <label class="auctions-choice">
          <input type="radio" name="auction-if-unpaid" value="second_bidder" [ngModel]="editing.ifUnpaid" (ngModelChange)="editing.ifUnpaid = $event; reviewed = false">
          <span><strong>{{ tr('Se non paga, passa al secondo miglior offerente') }}</strong>
            <small>{{ tr('Le offerte del vincitore vengono annullate: vince la miglior offerta valida successiva, con un nuovo termine, e riceve la tua email di vittoria.') }}</small></span></label>
        <label class="auctions-choice">
          <input type="radio" name="auction-if-unpaid" value="cancel_sale" [ngModel]="editing.ifUnpaid" (ngModelChange)="editing.ifUnpaid = $event; reviewed = false">
          <span><strong>{{ tr('Se non paga, la vendita viene annullata') }}</strong>
            <small>{{ tr('L’asta risulta annullata e l’opera non è venduta.') }}</small></span></label>
        <p class="auctions-muted">{{ tr('Sulla piattaforma non passano pagamenti: scaduto il termine sei tu a dire se il vincitore ha pagato.') }}</p>
      </fieldset>
      <fieldset class="auctions-payment" *ngIf="online.status.signedIn && online.testCapability === true">
        <legend>{{ tr('Asta di prova') }}</legend>
        <label class="auctions-choice">
          <input type="checkbox" name="auction-test" [ngModel]="editing.test === true" [disabled]="online.status.signedIn && online.testCapability !== true && editing.test !== true" (ngModelChange)="setTest($event)">
          <span><strong>{{ tr('Questa è un’asta di prova') }}</strong>
            <small>{{ tr('Non compare in home, nell’elenco delle aste né nella tua pagina. Si apre dall’area artista nel browser dopo l’accesso, con una sessione privata, ed è segnata come prova. Offerte ed email funzionano davvero. Non conta nel limite mensile e puoi eliminarla quando vuoi.') }}</small></span></label>
      </fieldset>
      <fieldset class="auctions-payment">
        <legend>{{ tr('Quando l’asta si chiude con un vincitore') }}</legend>
        <label>{{ tr('La tua email') }}
          <input type="email" maxlength="254" autocomplete="email" [(ngModel)]="editing.artistEmail" (ngModelChange)="reviewed = false">
          <small>{{ tr('Riceve nome ed email del vincitore. Non compare nella pagina pubblica.') }}</small></label>
        <label>{{ tr('Lingua delle email per te') }}
          <select [(ngModel)]="editing.artistLocale" (ngModelChange)="reviewed = false"><option *ngFor="let language of publicLanguages" [value]="language">{{ languageName(language) }}</option></select>
        </label>
        <label class="auctions-choice">
          <input type="radio" name="auction-winner-mode" value="contact_privately" [ngModel]="editing.winnerMode" (ngModelChange)="setWinnerMode($event)">
          <span><strong>{{ tr('Ricevo i dati del vincitore e lo contatto io') }}</strong>
            <small>{{ tr('Il vincitore riceve solo un avviso: lo contatterai tu per pagamento e consegna.') }}</small></span></label>
        <label class="auctions-choice">
          <input type="radio" name="auction-winner-mode" value="custom_email" [ngModel]="editing.winnerMode" (ngModelChange)="setWinnerMode($event)">
          <span><strong>{{ tr('Il vincitore riceve una mia email di vittoria') }}</strong>
            <small>{{ tr('Scrivi tu il messaggio, ad esempio con i dati per il pagamento. Rispondendo, il compratore scrive direttamente a te.') }}</small></span></label>
        <ng-container *ngIf="editing.winnerMode === 'custom_email'">
          <label class="auctions-choice"><input type="checkbox" [(ngModel)]="editing.winnerAutomatic" (ngModelChange)="reviewed = false"> {{ tr('Usa il messaggio automatico nella lingua del vincitore') }}</label>
          <ng-container *ngIf="!editing.winnerAutomatic"><label>{{ tr('Oggetto') }}
            <input type="text" maxlength="160" [(ngModel)]="editing.winnerSubject" (ngModelChange)="reviewed = false"></label>
          <label>{{ tr('Messaggio') }}
            <textarea rows="12" maxlength="2500" [(ngModel)]="editing.winnerBody" (ngModelChange)="reviewed = false"></textarea></label>
          <p class="auctions-muted">{{ tr('Campi sostituiti all’invio') }}:
            <span *ngFor="let p of placeholders; let last = last"><code>{{ p.token }}</code> {{ tr(p.label) }}{{ last ? '' : ' · ' }}</span></p>
          <p class="auctions-muted">{{ tr('In fondo al messaggio Repertica aggiunge una riga che spiega che arriva da te.') }}</p>
          <div><button type="button" (click)="resetWinnerEmail()">{{ tr('Ripristina il modello') }}</button></div></ng-container>
        </ng-container>
      </fieldset>
    </div>
    <rp-auction-gallery-selector [artwork]="galleryArtwork" [language]="language" [disabled]="publishing || reviewing" (choices)="galleryChoices = $event; reviewed = false"></rp-auction-gallery-selector>
    <div class="auctions-row auctions-editor-actions">
      <button type="button" (click)="cancelEdit()">{{ tr('Annulla') }}</button>
      <button type="button" (click)="save()">{{ tr('Salva bozza') }}</button>
      <button type="button" class="primary" (click)="review()" [disabled]="reviewing">{{ tr('Rivedi i dati da inviare') }}</button>
    </div>

    <div *ngIf="reviewed" class="auctions-review" role="region" [attr.aria-label]="tr('Dati da inviare')">
      <h4>{{ tr('Dati che verrebbero inviati') }}</h4>
      <table>
        <tbody><tr *ngFor="let row of rows"><th scope="row">{{ fieldLabel(row.field) }}</th><td [class.auctions-text]="row.field === 'winnerBody'">{{ rowValue(row) }}</td></tr></tbody>
      </table>
      <h4>{{ tr('Non vengono inviati') }}</h4>
      <ul><li *ngFor="let item of notSent">{{ tr(item) }}</li></ul>
      <button type="button" class="primary" (click)="publish()" [disabled]="!online.canPublish || publishing" [attr.aria-describedby]="'auctions-publish-reason'">{{ tr('Pubblica asta') }}</button>
      <p id="auctions-publish-reason" class="auctions-muted" *ngIf="!online.canPublish">{{ tr(publishHint) }}</p>
      <p class="auctions-muted" role="status" *ngIf="publishMessage">{{ publishMessage }}</p>
    </div>
  </section>
  </div>
</div>`,
  styleUrl: './auctions.component.css',
})
export class AuctionsComponent implements OnInit, OnChanges {
  @Input() artworks: Artwork[] = [];
  @Input() language: AppLanguage = 'en';
  /** Artwork chosen from its row ("Avvia asta"); opens a draft for it. */
  @Input() preselectedArtworkId: string | null = null;
  @Output() readonly consumed = new EventEmitter<void>();
  /** The artist wants to write to the winner of an auction: the app opens the mail window with this draft. */
  @Output() readonly composeToWinner = new EventEmitter<WinnerMailDraft>();

  /** The signed-in panel: reloaded from the server once a publication is confirmed, so the new auction shows. */
  @ViewChild(AuctionOnlineComponent) private onlinePanel?: AuctionOnlineComponent;
  @ViewChild('draftHeading') set draftHeading(heading: ElementRef<HTMLElement> | undefined) {
    if (heading) requestAnimationFrame(() => heading.nativeElement.focus());
  }
  @ViewChild('receiptHeading') set receiptHeading(heading: ElementRef<HTMLElement> | undefined) {
    if (heading) requestAnimationFrame(() => {
      if (heading.nativeElement.isConnected) heading.nativeElement.focus();
    });
  }
  publishing = false;
  reviewing = false;
  publishMessage = '';
  receiptMessage = '';
  view: 'registry' | 'drafts' = 'registry';
  private publicationReceipt: AuctionSummary | null = null;

  constructor(readonly online: AuctionOnlineService) {}

  get publishHint(): string {
    if (!this.online.status.available) return 'La pubblicazione si attiva solo con il collegamento verificato ad Auctions. Una pubblicazione richiederà sempre la tua conferma.';
    return this.online.status.signedIn ? 'Il profilo artista selezionato non è abilitato a pubblicare.' : 'Accedi con Repertica per pubblicare.';
  }
  readonly notSent = NOT_SENT;
  readonly paymentMethods = PAYMENT_METHODS;
  readonly publicLanguages = PUBLIC_AUCTION_LANGUAGES;
  languageName(language: PublicAuctionLanguage): string { return new Intl.DisplayNames([this.language], {type:'language'}).of(language) ?? language; }
  private regionLanguage = '';
  private regionChoices: {code:string; name:string}[] = [];
  get shippingRegions(): {code:string; name:string}[] {
    if (this.regionLanguage !== this.language) {
      this.regionLanguage = this.language;
      const names = new Intl.DisplayNames([this.language], {type:'region'});
      this.regionChoices = SHIPPING_REGIONS.map(code => ({code, name:names.of(code) ?? code})).sort((a,b) => a.name.localeCompare(b.name, this.language));
    }
    return this.regionChoices;
  }
  paymentMethodLabel(method: PaymentMethod): string {
    return {bank_transfer:'Bonifico bancario', card:'Carta', paypal:'PayPal', cash_on_collection:'Contanti al ritiro'}[method];
  }
  togglePaymentMethod(method: PaymentMethod, checked: boolean): void {
    const delivery = this.editing?.delivery;
    if (!delivery) return;
    delivery.paymentMethods = PAYMENT_METHODS.filter(item => item === method ? checked : delivery.paymentMethods.includes(item));
    this.reviewed = false;
  }
  readonly placeholders = WINNER_PLACEHOLDERS;
  readonly timeZone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } })();
  drafts: LocalAuctionDraft[] = [];
  editing: AuctionDraft | null = null;
  startsLocal = '';
  endsLocal = '';
  startingText = '';
  incrementText = '';
  reserveText = '';
  rows: ReviewRow[] = [];
  reviewed = false;
  private reviewedTenant: string | null = null;
  private reviewedSite: string | null = null;
  private reviewedDraft = '';
  private reviewedDestination: AuctionDestination | null = null;
  galleryChoices: GalleryChoice[] = [];
  private reviewedGallery: GalleryChoice[] = [];
  get galleryArtwork():Artwork|null { return this.artworks.find(a=>a.id===this.editing?.artworkId) ?? null; }
  private reviewedGalleryFingerprint = '';
  private reviewedCover = '';
  private reviewedTitleEn: string | null = null;
  error = '';

  tr(label: string): string { return translate(label, this.language); }

  get confirmedPublication(): AuctionSummary | null {
    return this.online.status.signedIn && this.publicationReceipt?.tenantId === this.online.tenantId
      ? this.publicationReceipt : null;
  }

  publicationLinks(auction: AuctionSummary): AuctionPublicLink[] {
    const language:PublicAuctionLanguage = (PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(this.language) ? this.language as PublicAuctionLanguage : 'en';
    return auctionPublicLinks(auction, language, this.online.status.development);
  }

  publicationLinkChannel(_index: number, link: AuctionPublicLink): string { return link.channel; }

  dismissPublicationReceipt(): void {
    this.publicationReceipt = null;
    this.receiptMessage = '';
  }

  async copyPublicationLink(field: HTMLInputElement): Promise<void> {
    const receipt = this.confirmedPublication;
    if (!receipt || !field.value) return;
    try {
      await navigator.clipboard.writeText(field.value);
      if (this.confirmedPublication === receipt) this.receiptMessage = this.tr('Copiato negli appunti.');
    } catch {
      if (this.confirmedPublication !== receipt) return;
      field.focus();
      field.select();
      this.receiptMessage = this.tr('Non è stato possibile copiare: seleziona il testo e copialo a mano.');
    }
  }

  async openTestManagement(): Promise<void> {
    try { await this.online.openManagement(); }
    catch { this.receiptMessage = this.tr('Impossibile aprire il browser di sistema.'); }
  }

  private get store(): KeyValueStore | null {
    try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
  }
  get available(): Artwork[] { return this.artworks.filter(a => a.status === 'available'); }
  get destination(): AuctionDestination {
    return auctionDestination(this.editing ?? {}, !!this.online.selectedTenant?.personalSite);
  }
  setCurrency(value: unknown): void {
    if (!this.editing || !isAuctionCurrency(value) || !this.online.publicationCurrencies.includes(value)) return;
    this.editing.currency = value;
    this.reviewed = false;
  }
  setDestination(destination: AuctionDestination): void {
    if (!this.editing || (destination !== 'auctions' && (!this.online.canPublishPersonalSite || this.editing.test === true))) return;
    this.editing.destination = destination;
    this.reviewed = false;
  }
  setTest(test: boolean): void {
    if (!this.editing || (test && (!this.online.status.signedIn || this.online.testCapability !== true))) return;
    this.editing.test = test;
    // Test auctions cannot use the personal-site channel; make the change visible
    // before review rather than silently publishing to a different destination.
    if (test) this.editing.destination = 'auctions';
    this.reviewed = false;
  }
  async checkTestCapability(): Promise<void> {
    try { await this.online.refreshTestCapability(); this.error = ''; }
    catch (error) {
      const code = error instanceof Error ? error.message : '';
      this.error = this.tr(ERRORS[code] ?? ERRORS['test_auction_capability_unavailable']);
    }
  }

  ngOnInit(): void { this.refresh(); this.openPreselected(); void this.online.refreshStatus(); }
  ngOnChanges(changes: SimpleChanges): void { if (changes['preselectedArtworkId']) this.openPreselected(); }

  private refresh(): void { const s = this.store; this.drafts = s ? loadDrafts(s) : []; }
  private openPreselected(): void {
    const id = this.preselectedArtworkId;
    if (!id) return;
    const artwork = this.artworks.find(a => a.id === id);
    this.consumed.emit();
    if (!artwork) return;
    const existing = this.drafts.find(d => d.artworkId === id);
    if (existing) this.edit(existing);
    else if (artwork.status === 'available') this.begin(newAuctionDraft(artwork));
    else {
      this.view = 'drafts';
      this.error = this.tr(ERRORS['artwork_not_available']);
    }
  }

  artworkTitle(id: string): string { return this.artworks.find(a => a.id === id)?.title ?? '—'; }
  existingDraft(id: string): boolean { return this.drafts.some(d => d.artworkId === id) && this.editing?.artworkId === id; }

  startNew(): void {
    const free = this.available.find(a => !this.drafts.some(d => d.artworkId === a.id)) ?? this.available[0];
    if (!free) return;
    // The last choices for the winner made on this computer prefill the new draft.
    this.begin({ ...newAuctionDraft(free), ...(this.store ? loadWinnerDefaults(this.store) : {}) });
  }
  edit(d: LocalAuctionDraft): void { this.publishMessage = ''; this.begin({ ...d }); }
  private begin(draft: AuctionDraft): void {
    this.dismissPublicationReceipt();
    this.view = 'drafts';
    this.galleryChoices = []; this.editing = { ...draft };
    this.editing.delivery = draft.delivery ? { ...draft.delivery, countries:[...draft.delivery.countries], paymentMethods:[...draft.delivery.paymentMethods] } : newDeliveryDraft();
    this.editing.videoUrl = draft.videoUrl ?? '';
    this.editing.localized = draft.localized ? {sourceLanguage:draft.localized.sourceLanguage, translations:{
      it:{...draft.localized.translations.it}, en:{...draft.localized.translations.en}, es:{...draft.localized.translations.es}, fr:{...draft.localized.translations.fr}}} : newAuctionTranslations();
    this.startsLocal = utcToLocalInput(draft.startsAt);
    this.endsLocal = utcToLocalInput(draft.endsAt);
    this.startingText = centsToEuro(draft.startingAmount);
    this.incrementText = centsToEuro(draft.minimumIncrementAmount);
    this.reserveText = centsToEuro(draft.reserveAmount ?? null);
    if (!this.editing.winnerMode) this.editing.winnerMode = 'contact_privately';
    if (!this.editing.artistLocale) this.editing.artistLocale = (PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(this.language) ? this.language as PublicAuctionLanguage : 'en';
    if (this.editing.paymentDays === undefined) this.editing.paymentDays = PAYMENT_DAYS_DEFAULT;
    if (!this.editing.ifUnpaid) this.editing.ifUnpaid = 'second_bidder';
    this.reviewed = false; this.error = ''; this.rows = [];
  }
  pickArtwork(id: string): void {
    const a = this.artworks.find(x => x.id === id);
    if (!a || !this.editing) return;
    this.begin({ ...newAuctionDraft(a), ...this.drafts.find(d => d.artworkId === id) });
  }
  cancelEdit(): void { this.editing = null; this.reviewed = false; this.error = ''; }

  /** The template is offered the first time the artist chooses the winner e-mail. */
  setWinnerMode(mode: WinnerMode): void {
    if (!this.editing) return;
    this.editing.winnerMode = mode;
    this.reviewed = false;
    if (mode === 'custom_email' && !(this.editing.winnerBody ?? '').trim()) this.fillWinnerTemplate();
  }
  async resetWinnerEmail(): Promise<void> {
    if (!this.editing) return;
    if ((this.editing.winnerBody ?? '').trim() && !(await confirmed(this.tr('Sostituire oggetto e messaggio con il modello?')))) return;
    this.fillWinnerTemplate();
  }
  private fillWinnerTemplate(): void {
    if (!this.editing) return;
    const template = defaultWinnerEmail(this.language, this.store ? loadSavedBankDetails(this.store) : null);
    this.editing.winnerSubject = template.subject;
    this.editing.winnerBody = template.body;
    this.reviewed = false;
  }

  private collect(): AuctionDraft | null {
    const e = this.editing;
    if (!e) return null;
    return { artworkId: e.artworkId, title: e.title, description: e.description,
      startsAt: localInputToUtc(this.startsLocal), endsAt: localInputToUtc(this.endsLocal),
      startingAmount: euroToCents(this.startingText), minimumIncrementAmount: euroToCents(this.incrementText),
      currency: e.currency ?? 'EUR',
      videoUrl: e.videoUrl ?? '',
      ...(e.delivery ? { delivery:{...e.delivery, countries:[...e.delivery.countries], paymentMethods:[...e.delivery.paymentMethods]} } : {}),
      ...(e.localized ? {localized:{sourceLanguage:e.localized.sourceLanguage, translations:{
        it:{...e.localized.translations.it}, en:{...e.localized.translations.en}, es:{...e.localized.translations.es}, fr:{...e.localized.translations.fr}}}} : {}),
      reserveAmount: this.reserveText.trim() ? euroToCents(this.reserveText) ?? -1 : null,
      artistEmail: e.artistEmail ?? '', ...(e.artistLocale ? {artistLocale:e.artistLocale} : {}), winnerMode: e.winnerMode ?? 'contact_privately',
      ...(e.winnerAutomatic === true ? {winnerAutomatic:true} : {}), winnerSubject: e.winnerSubject ?? '',
      winnerBody: e.winnerBody ?? '', alsoRepertica: e.alsoRepertica === true,
      ...(e.destination !== undefined ? { destination: e.destination } : {}),
      paymentDays: e.paymentDays ?? null, ifUnpaid: e.ifUnpaid ?? 'second_bidder',
      ...(e.test === true ? { test: true } : {}) };
  }

  save(): void {
    const draft = this.collect(), store = this.store;
    if (!draft) return;
    if (!store) { this.error = this.tr('Impossibile salvare la bozza su questo computer'); return; }
    try { this.drafts = saveDraft(store, draft); saveWinnerDefaults(store, draft); this.error = ''; this.editing = null; this.reviewed = false; }
    catch { this.error = this.tr('Impossibile salvare la bozza su questo computer'); }
  }
  async discard(d: LocalAuctionDraft): Promise<void> {
    const store = this.store;
    if (!store || !(await confirmed(this.tr('Eliminare questa bozza? L’opera non verrà eliminata.')))) return;
    try { this.drafts = removeDraft(store, d.artworkId); } catch { this.error = this.tr('Impossibile salvare la bozza su questo computer'); }
  }
  async review(): Promise<void> {
    const draft = this.collect();
    if (!draft || this.reviewing) return;
    const artwork = this.artworks.find(a => a.id === draft.artworkId);
    if (!artwork?.image_path) { this.reviewed = false; this.error = this.tr(ERRORS['artwork_image_missing']); return; }
    const snapshot=JSON.stringify(draft), cover=artwork.image_path;
    this.reviewed=false; this.reviewing=true;
    try {
      const photos=await api.listArtworkGallery(artwork.id);
      const available=auctionGallerySelection(artwork,photos), gallery=this.galleryChoices.map(choice=>({...choice}));
      if (gallery.some(choice=>!available.includes(choice.id))) throw new Error('review_changed');
      if (JSON.stringify(this.collect())!==snapshot || this.artworks.find(a=>a.id===artwork.id)?.image_path!==cover) throw new Error('review_changed');
      this.reviewedTitleEn = publicAuctionTitleEn(artwork.title_en);
      this.rows = reviewRows(draft, Date.now(), publicArtworkFrom(artwork), this.reviewedTitleEn);
      this.reviewedTenant = this.online.tenantId;
      this.reviewedSite = this.online.selectedTenant?.personalSite?.slug ?? null;
      this.reviewedDestination = auctionDestination(draft, !!this.reviewedSite);
      const channel = destinationSite(this.reviewedDestination, this.reviewedSite); // Fail closed when the selected site is no longer available.
      validateTestChannel(draft, channel);
      this.reviewedDraft = JSON.stringify(draft);
      this.reviewedGallery=gallery; this.reviewedCover=cover;
      this.reviewedGalleryFingerprint=auctionGalleryFingerprint(gallery.map(choice=>choice.id),photos);
      this.rows.push({ field:'channels', value: destinationLabel(this.reviewedDestination) });
      this.rows.push({ field:'galleryImages', value:String(gallery.length) });
      this.reviewed = true; this.error = '';
    }
    catch (e) {
      this.reviewed = false;
      const code = e instanceof Error ? e.message : '';
      this.error = this.tr(ERRORS[code] ?? (code === 'review_changed' ? 'Le fotografie o i dati sono cambiati: rivedi prima di pubblicare.' : 'Dati non validi'));
    } finally { this.reviewing=false; }
  }
  private outcomeMessage(state: string, reason: string | null): string {
    if (state === 'confirmed') return this.tr('Asta pubblicata: confermata dal server. La bozza locale è chiusa: l’asta è tra le aste online.');
    if (state === 'rejected') return this.tr('Pubblicazione rifiutata dal server') + (reason ? ': ' + this.refusal(reason) : '.');
    return this.tr('Conferma in sospeso: la risposta del server non è arrivata. Riprova dall’elenco delle pubblicazioni da confermare.');
  }

  refusal(reason: string): string { return publicationRefusal(reason, this.language); }

  /** Once the server shows the auction, the local draft is closed: publishing it again would only be refused. */
  private async published(artworkId: string, auction: AuctionSummary | null): Promise<void> {
    this.publicationReceipt = auction;
    this.receiptMessage = '';
    const store = this.store;
    if (store) { try { this.drafts = removeDraft(store, artworkId); } catch { /* the draft simply stays */ } }
    if (this.editing?.artworkId === artworkId) { this.editing = null; this.reviewed = false; }
    // Earlier refused requests for the same artwork are now moot.
    for (const entry of this.online.publications.filter(p => p.artworkId === artworkId && p.operation.state === 'rejected')) {
      this.online.discardPublication(entry);
    }
    await this.onlinePanel?.reload();
  }

  /** Sends exactly the reviewed request, after an explicit confirmation. */
  async publish(): Promise<void> {
    const draft = this.collect();
    if (!draft || !this.reviewed || !this.online.canPublish) return;
    const unchanged = () => this.reviewed && this.online.canPublish && this.reviewedTenant === this.online.tenantId
      && this.reviewedSite === (this.online.selectedTenant?.personalSite?.slug ?? null)
      && this.reviewedDraft === JSON.stringify(this.collect())
      && this.reviewedDestination === auctionDestination(draft, !!this.reviewedSite);
    if (!unchanged()) {
      this.reviewed = false; this.error = this.tr('Il profilo è cambiato: rivedi i dati prima di pubblicare.'); return;
    }
    const question = this.reviewedSite ? 'Pubblicare l’asta nei canali mostrati nella revisione?' : 'Pubblicare l’asta su Repertica Auctions? Verranno inviati solo i dati mostrati nella revisione.';
    if (!(await confirmed(this.tr(question)))) return;
    if (!unchanged()) {
      this.reviewed = false; this.error = this.tr('Il profilo è cambiato: rivedi i dati prima di pubblicare.'); return;
    }
    this.publishing = true; this.publishMessage = this.tr('Invio in corso…');
    try {
      const artwork=this.artworks.find(a=>a.id===draft.artworkId);
      if (!artwork) throw new Error('review_changed');
      const photos=await api.listArtworkGallery(artwork.id);
      if (artwork.image_path!==this.reviewedCover || publicAuctionTitleEn(artwork.title_en) !== this.reviewedTitleEn
          || this.reviewedGallery.some(choice=>!auctionGallerySelection(artwork,photos).includes(choice.id))
          || JSON.stringify(this.galleryChoices)!==JSON.stringify(this.reviewedGallery)
          || auctionGalleryFingerprint(this.reviewedGallery.map(choice=>choice.id),photos)!==this.reviewedGalleryFingerprint
          || !unchanged()) throw new Error('review_changed');
      const { operation, auction, needsSignIn } = await this.online.publish(draft, draft.title.trim(),
        artwork, { destination: this.reviewedDestination!, siteSlug: this.reviewedSite }, this.reviewedGallery, this.reviewedTitleEn);
      if (operation.state === 'confirmed') await this.published(draft.artworkId, auction);
      this.publishMessage = needsSignIn ? this.tr('Sessione scaduta: accedi di nuovo.') : auction ? '' : this.outcomeMessage(operation.state, operation.reason);
    } catch (e) {
      // Native errors arrive as strings (no image, network), service errors as Error codes.
      const code = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
      if (code==='review_changed') this.reviewed=false;
      this.publishMessage = this.tr(ERRORS[code] ?? (code === 'review_changed' ? 'Le fotografie o i dati sono cambiati: rivedi prima di pubblicare.' : 'Pubblicazione non avviata.'));
    } finally { this.publishing = false; }
  }

  async retryPublication(entry: PendingPublication): Promise<void> {
    this.publishing = true;
    try {
      const { operation, auction } = await this.online.retryPublication(entry);
      if (operation.state === 'confirmed') await this.published(entry.artworkId, auction);
      this.publishMessage = auction ? '' : this.outcomeMessage(operation.state, operation.reason);
    } catch { this.publishMessage = this.tr('Riprova non riuscita: controlla il profilo artista selezionato e la connessione.'); }
    finally { this.publishing = false; }
  }

  async forgetPublication(entry: PendingPublication): Promise<void> {
    if (await confirmed(this.tr('Rimuovere questa richiesta dall’elenco? Se il server l’aveva ricevuta, l’asta resta pubblicata e la trovi tra le aste online.'))) {
      this.online.discardPublication(entry);
    }
  }

/** Dates in the interface language (Angular's DatePipe would use its default en-US locale). */
  when(value: string | null, style: 'short' | 'medium'): string {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString(this.language, { dateStyle: style, timeStyle: style });
  }

  fieldLabel(field: string): string {
    if (field.startsWith('title_') || field.startsWith('description_')) {
      const [kind, code] = field.split('_');
      if ((PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(code)) return this.tr(kind === 'title' ? 'Titolo tradotto' : 'Descrizione tradotta') + ' · ' + this.languageName(code as PublicAuctionLanguage);
    }
    const labels: Record<string, string> = { title: 'Titolo pubblico', titleEn: 'Titolo pubblico in inglese', description: 'Descrizione pubblica',
      sourceLanguage: 'Lingua originale dell’opera',
      startsAt: 'Inizio (UTC)', endsAt: 'Fine (UTC)', startingAmount: 'Prezzo di partenza',
      minimumIncrementAmount: 'Rilancio minimo', currency: 'Valuta', reserveAmount: 'Prezzo di riserva',
      artistEmail: 'La tua email', winnerMode: 'Contatto con il vincitore', winnerSubject: 'Oggetto dell’email di vittoria',
      artistLocale: 'Lingua delle email per te', winnerAutomatic: 'Messaggio automatico nella lingua del vincitore',
      videoUrl: 'Video dell’opera', shippingMode: 'Spedizione dell’opera', shippingCountries: 'Destinazioni ammesse',
      pickup: 'Ritiro di persona', origin: 'Luogo di partenza', shippingEstimate: 'Stima spedizione nazionale',
      publicContact: 'Recapito pubblico', paymentMethods: 'Metodi di pagamento accettati',
      winnerBody: 'Messaggio per il vincitore', paymentDays: 'Termine di pagamento (giorni)', ifUnpaid: 'Se il vincitore non paga', test: 'Asta di prova', mainImage: 'Fotografia principale', year: 'Anno', technique: 'Tecnica',
      support: 'Supporto', dimensions: 'Misure', channels: 'Canali di pubblicazione', galleryImages:'Fotografie aggiuntive' };
    return this.tr(labels[field] ?? field);
  }

  rowValue(row: ReviewRow): string {
    if ((row.field === 'sourceLanguage' || row.field === 'artistLocale') && (PUBLIC_AUCTION_LANGUAGES as readonly string[]).includes(row.value)) return this.languageName(row.value as PublicAuctionLanguage);
    if (row.field === 'winnerAutomatic') return this.tr('Sì');
    if (['startingAmount', 'minimumIncrementAmount', 'reserveAmount'].includes(row.field)) {
      const currency: AuctionCurrency = this.editing?.currency ?? 'EUR';
      return formatAuctionAmount(Number(row.value), currency, this.language);
    }
    if (row.field === 'channels') return this.tr(row.value);
    if (row.field === 'test') return this.tr('Sì');
    if (row.field === 'pickup') return this.tr('Sì');
    if (row.field === 'shippingMode') return this.tr(({worldwide:'Estero su preventivo', countries:'Solo Paesi o territori selezionati', none:'Nessuna spedizione'} as Record<string,string>)[row.value] ?? row.value);
    if (row.field === 'paymentMethods') return row.value.split(', ').map(value => (PAYMENT_METHODS as readonly string[]).includes(value) ? this.tr(this.paymentMethodLabel(value as PaymentMethod)) : value).join(', ');
    if (row.field === 'ifUnpaid') return this.tr(row.value === 'cancel_sale' ? 'La vendita viene annullata' : 'Passa al secondo miglior offerente');
    if (row.field === 'mainImage') return this.tr('Dall’archivio, ridotta a 2400 px e senza metadati (EXIF, GPS)');
    if (row.field === 'winnerMode') {
      return this.tr(row.value === 'custom_email' ? 'Il vincitore riceve una mia email di vittoria' : 'Ricevo i dati del vincitore e lo contatto io');
    }
    return row.value;
  }
}
