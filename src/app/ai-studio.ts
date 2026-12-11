/**
 * Repertica AI in the Desktop: types of the native bridge (src-tauri/src/ai_studio.rs) and the pure rules of the
 * screens. The webview never sees the access token or the OpenAI key; it asks the native side for one thing at a
 * time. Valid analyses can be saved automatically; poems and translations still need a person's review.
 */
export type AiState = 'loading' | 'ready' | 'signed_out' | 'not_enabled' | 'unavailable';
export type AiOperation = 'analysis' | 'poem' | 'translation';

export interface AiModel { id: string; label: string; input: number; output: number; efforts: string[]; }
export interface AiBudget { budgetMicroUsd: number; since: string; spentMicroUsd: number; reservedMicroUsd: number; }
export interface AiServiceStatus {
  enabled: boolean; pricesCheckedOn: string; assetTypes: string[]; models: AiModel[];
  defaults: Record<AiOperation, { model: string; effort: string }>; budget: AiBudget;
}
export interface AiSummaryRow {
  operation: AiOperation; model: string; jobs: number; completed: number; costMicroUsd: number;
  averageMicroUsd: number | null; inputTokens: number; outputTokens: number;
}
export interface AiJobRow {
  id: string; requestId: string; operation: AiOperation; model: string; effort: string; artworkLabel: string | null;
  status: string; errorCode: string | null; createdAt: string; costMicroUsd: number | null;
}
export interface AiUsage { budget: AiBudget; summary: AiSummaryRow[]; recent: AiJobRow[]; }

export interface AiRun {
  id: string; artworkId: string; operation: AiOperation; model: string; effort: string; language: string | null;
  status: 'sending' | 'uncertain' | 'queued' | 'running' | 'completed' | 'failed';
  jobId: string | null; errorCode: string | null; result: any; costMicroUsd: number | null; usage: any;
  review: 'pending' | 'applied' | 'discarded'; applied: any; createdAt: string;
}
export interface AiText { language: string; subtitle: string | null; poeticText: string | null; }
export interface AiArtwork { texts: AiText[]; hasImage: boolean; detailImages: number; hasInterpretation: boolean; runs: AiRun[]; }
export interface AiStartInput {
  artworkId: string; operation: AiOperation; model: string; effort: string; includeDetails: boolean;
  includeInterpretation: boolean; autoApply?: boolean; assetTypes?: string[]; artistNote?: string; sources?: string; direction?: string;
  targetLanguage?: string;
}
export interface AiApplyInput {
  title?: string; subtitle?: string; description?: string; poeticText?: string; poemIt?: string; poemEn?: string;
  assetTypes?: string[];
}

/** MCP runs can be approved automatically; that is not a human review. */
export function analysisApprovalLabel(applied: { automatic?: boolean } | null | undefined): string {
  return applied?.automatic === true ? 'Approvata automaticamente' : 'Approvata';
}

export const OPERATION_LABELS: Record<AiOperation, string> = { analysis: 'Analisi', poem: 'Poesia', translation: 'Traduzione' };
export const EFFORT_LABELS: Record<string, string> = {
  none: 'Nessuno', low: 'Basso', medium: 'Medio', high: 'Alto', xhigh: 'Molto alto', max: 'Massimo',
};
export const ASSET_LABELS: Record<string, string> = {
  ANALISI_VISIVA: 'Analisi visiva', ANALISI_COMPOSITIVA: 'Analisi compositiva', ANALISI_CROMATICA: 'Analisi cromatica',
  ANALISI_TECNICA: 'Analisi tecnica', ANALISI_EMOTIVA: 'Analisi emotiva', ANALISI_SIMBOLICA: 'Analisi simbolica',
  ANALISI_CONCETTUALE: 'Analisi concettuale', RIFERIMENTI_ARTISTICI: 'Riferimenti artistici', PRESENZA_FISICA: 'Presenza fisica',
  VALUTAZIONE_CURATORIALE: 'Valutazione curatoriale', INDICIZZAZIONE_RICERCA: 'Indicizzazione per la ricerca',
  KNOWLEDGE_DNA_BOZZA: 'Impronta dell’opera (bozza)', REVISIONE_CRITICA: 'Revisione critica',
};
export const ASSET_STATE_LABELS: Record<string, string> = {
  COMPLETO: 'Completo', PARZIALE: 'Parziale', NON_APPLICABILE: 'Non applicabile', NON_DETERMINABILE: 'Non determinabile',
};
export const EPISTEMIC_LABELS: Record<string, string> = {
  DATO_DATABASE: 'Dato d’archivio', OSSERVAZIONE_CERTA: 'Osservazione certa', OSSERVAZIONE_PROBABILE: 'Osservazione probabile',
  DEDUZIONE_TECNICA: 'Deduzione tecnica', INTERPRETAZIONE: 'Interpretazione', VALUTAZIONE_CURATORIALE: 'Valutazione curatoriale',
  SPECULAZIONE: 'Ipotesi',
};

export const ERROR_MESSAGES: Record<string, string> = {
  sign_in_required: 'La sessione Repertica è scaduta: accedi di nuovo.',
  ai_not_enabled: 'Questo account Repertica non è abilitato alle funzioni IA.',
  ai_inactive: 'Il servizio IA è spento.',
  ai_unavailable: 'Il servizio IA non è raggiungibile in questo momento.',
  identity_unavailable: 'Il servizio di accesso Repertica non risponde. Riprova tra poco.',
  network_unavailable: 'Connessione non riuscita: controlla la rete.',
  monthly_budget_exceeded: 'Il limite di spesa del mese non basta per questa richiesta.',
  queue_full: 'Ci sono già troppe richieste in coda: attendi che finiscano.',
  openai_key_rejected: 'OpenAI ha rifiutato la chiave del servizio.',
  openai_credit_exhausted: 'Il credito API di OpenAI è esaurito.',
  openai_rate_limited: 'OpenAI ha ricevuto troppe richieste: riprova tra qualche minuto.',
  openai_unavailable: 'OpenAI non ha risposto correttamente.',
  openai_request_rejected: 'OpenAI ha rifiutato la richiesta.',
  openai_timeout: 'OpenAI ha impiegato troppo tempo.',
  openai_connection_lost: 'La connessione con OpenAI si è interrotta.',
  output_truncated: 'La risposta era troppo lunga ed è stata interrotta: riprova con meno sezioni o un livello di ragionamento più basso.',
  model_refused: 'Il modello ha rifiutato la richiesta.',
  invalid_model_output: 'La risposta del modello non rispetta il formato previsto.',
  interrupted: 'Il servizio si è riavviato durante l’elaborazione.',
  not_received: 'La richiesta non è arrivata al servizio: puoi riprovare.',
  job_not_found: 'Il servizio non conosce più questa richiesta.',
  result_expired: 'Il risultato non è più disponibile sul servizio.',
  artwork_not_found: 'Opera non trovata.',
  artwork_image_missing: 'Serve la copertina dell’opera.',
  artwork_image_invalid: 'Una fotografia dell’opera non si può leggere.',
  artwork_image_too_large: 'Una fotografia dell’opera è troppo grande.',
  sources_too_long: 'Il testo di partenza è troppo lungo.',
  text_too_long: 'Il testo è troppo lungo.',
  invalid_language: 'Indica un codice lingua valido, per esempio en, fr o pt-br.',
  nothing_to_save: 'Non c’è nulla da salvare.',
  already_reviewed: 'Questo risultato è già stato salvato o scartato.',
  result_not_ready: 'Il risultato non è ancora pronto.',
  export_failed: 'Il file non è stato salvato.',
  invalid_request: 'Richiesta non valida.',
};

export function errorCode(error: unknown): string {
  const text = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  return /^[a-z_]{3,60}$/.test(text) ? text : '';
}
/** Italian key of the message for a code; anything unknown stays readable through its code. */
export function errorKey(code: string | null | undefined): string {
  return (code && ERROR_MESSAGES[code]) || 'Operazione non riuscita.';
}

export function isActive(run: Pick<AiRun, 'status'>): boolean {
  return ['sending', 'uncertain', 'queued', 'running'].includes(run.status);
}

/** Costs are counted in millionths of a US dollar; small amounts keep four decimals. */
export function formatUsd(micro: number | null | undefined, locale: string): string {
  if (micro === null || micro === undefined) return '—';
  const value = micro / 1_000_000;
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2, maximumFractionDigits: value !== 0 && Math.abs(value) < 1 ? 4 : 2 }).format(value);
}

export function wordCount(text: string | null | undefined): number {
  return (text ?? '').trim().split(/\s+/).filter(Boolean).length;
}

export function validLanguage(code: string): boolean { return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code); }

/** True when saving would replace a text that is already there with a different one. */
export function replacesText(pairs: readonly [current: string | null | undefined, next: string | null | undefined][]): boolean {
  return pairs.some(([current, next]) => !!current?.trim() && !!next?.trim() && current.trim() !== next.trim());
}

/** Structured data of one analysis asset as readable lines. */
export function dataLines(data: unknown): { key: string; value: string }[] {
  if (!data || typeof data !== 'object') return [];
  const text = (v: unknown): string => Array.isArray(v) ? v.map(text).join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '');
  return Object.entries(data as Record<string, unknown>).map(([key, value]) => ({ key: key.replaceAll('_', ' '), value: text(value) }));
}

export function textOf(texts: readonly AiText[], language: string): AiText {
  return texts.find(t => t.language.toLowerCase() === language) ?? { language, subtitle: null, poeticText: null };
}
