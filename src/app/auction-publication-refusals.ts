import { translate, type AppLanguage } from './i18n';

/** Messages for artist-v1 publication refusals; never infer private auction details. */
const REFUSALS: Record<string, string> = {
  public_details_exist: 'Questa asta è già stata pubblicata con un titolo o una descrizione diversi: la trovi tra le aste online.',
  auction_exists: 'Questa richiesta è già stata usata per un’altra asta.',
  idempotency_conflict: 'Questa richiesta è già stata usata con dati diversi.',
  tenant_access_denied: 'Non sei autorizzato a pubblicare per questo profilo artista.',
  artwork_auction_overlap: 'L’opera non è disponibile per questo periodo. Chiedi al responsabile delle prove o al proprietario di verificare.',
  artwork_reconciliation_required: 'Collega alle rispettive opere le aste attive non ancora collegate nello stesso periodo. Se non vedi una prova, chiedi al responsabile delle prove o al proprietario di riconciliarla.',
  fictional_test_declaration_required: 'Per una prova senza scheda opera serve dichiarare esplicitamente che è interamente fittizia.',
  artwork_identity_required: 'Aggiorna Repertica Studio per pubblicare aste con il controllo delle opere.',
  artwork_not_found: 'L’opera non è più disponibile nell’archivio collegato.',
};

export function publicationRefusal(reason: string, language: AppLanguage): string {
  return REFUSALS[reason] ? translate(REFUSALS[reason], language) : reason;
}
