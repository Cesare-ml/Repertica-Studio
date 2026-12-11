/** Public delivery information. None of these fields is taken from the private archive. */
export const SHIPPING_REGIONS = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
export const PAYMENT_METHODS = ['bank_transfer', 'card', 'paypal', 'cash_on_collection'] as const;
export type PaymentMethod = typeof PAYMENT_METHODS[number];
export type ShippingMode = '' | 'worldwide' | 'countries' | 'none';

export interface DeliveryDraft {
  mode: ShippingMode; countries: string[]; pickup: boolean;
  originCountry: string; originCity: string; estimateMin: string; estimateMax: string;
  contact: string; paymentMethods: PaymentMethod[]; otherPaymentMethods: string;
}
export function newDeliveryDraft(): DeliveryDraft {
  return { mode:'', countries:[], pickup:false, originCountry:'', originCity:'', estimateMin:'', estimateMax:'',
    contact:'', paymentMethods:[], otherPaymentMethods:'' };
}

/** Drafts can be incomplete, but malformed storage must never enter a form or request. */
export function isDeliveryDraft(value: unknown): value is DeliveryDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  const text = (key: string, max: number) => typeof d[key] === 'string' && (d[key] as string).length <= max;
  return ['', 'worldwide', 'countries', 'none'].includes(d['mode'] as string) && typeof d['pickup'] === 'boolean'
    && Array.isArray(d['countries']) && d['countries'].length <= SHIPPING_REGIONS.length
    && d['countries'].every(code => typeof code === 'string' && SHIPPING_REGIONS.includes(code))
    && text('originCountry', 2) && text('originCity', 80) && text('estimateMin', 28) && text('estimateMax', 28)
    && text('contact', 512) && text('otherPaymentMethods', 160)
    && Array.isArray(d['paymentMethods']) && d['paymentMethods'].length <= PAYMENT_METHODS.length
    && d['paymentMethods'].every(method => (PAYMENT_METHODS as readonly unknown[]).includes(method));
}

const invalid = (): never => { throw new Error('invalid_delivery'); };
const amount = (text: string): number | null => {
  if (!text.trim()) return null;
  const match = /^\s*(\d{1,9})(?:[.,](\d{1,2}))?\s*$/.exec(text);
  if (!match) return invalid();
  const value = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || '0');
  return value <= 1_000_000_000 ? value : invalid();
};
const safeText = (value: string, max: number): string | null => {
  const trimmed = value.trim();
  if (trimmed.length > max || /[\u0000-\u001f\u007f]/.test(trimmed)) return invalid();
  return trimmed || null;
};

/** Build the exact server contract and validate before the artist reviews it. */
export function deliveryTerms(draft: DeliveryDraft | undefined): { shipping?: object; delivery?: object } {
  if (draft === undefined) return {};
  if (!isDeliveryDraft(draft)) return invalid();
  const countries = draft.mode === 'countries' ? [...new Set(draft.countries)].sort() : [];
  if (draft.mode === 'countries' && !countries.length) return invalid();
  const shipping = draft.mode ? { mode:draft.mode, countries, pickup:draft.pickup } : null;
  const originCountry = draft.originCountry || null;
  if (originCountry && !SHIPPING_REGIONS.includes(originCountry)) return invalid();
  const originCity = safeText(draft.originCity, 80);
  if (originCity && !originCountry) return invalid();
  const min = amount(draft.estimateMin), max = amount(draft.estimateMax);
  if (max !== null && min === null) return invalid();
  if (min !== null && (!originCountry || draft.mode === 'none' || (draft.mode === 'countries' && !countries.includes(originCountry)) || (max !== null && max < min))) return invalid();
  const estimate = min === null ? null : { minCents:min, maxCents:max ?? min };
  const contact = safeText(draft.contact, 512);
  if (contact) {
    let valid = contact.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(contact);
    if (/^https:\/\//i.test(contact)) {
      try { const url = new URL(contact); valid = url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && url.href.length <= 512; } catch { valid = false; }
    }
    if (!valid) return invalid();
  }
  const paymentMethods = PAYMENT_METHODS.filter(method => draft.paymentMethods.includes(method));
  const otherPaymentMethods = safeText(draft.otherPaymentMethods, 160);
  const details = originCountry || contact || paymentMethods.length || otherPaymentMethods
    ? { originCountry, originCity, estimate, contact, ...(paymentMethods.length ? { paymentMethods } : {}),
        ...(otherPaymentMethods ? { otherPaymentMethods } : {}) } : null;
  return { ...(shipping ? {shipping} : {}), ...(details ? {delivery:details} : {}) };
}

/** Return the canonical link used by the server, or reject a non-YouTube address. */
export function auctionVideoUrl(value: string | undefined): string | null {
  if (value === undefined || !value.trim()) return null;
  const text = value.trim();
  if (value.length > 300 || /[\s\u0000-\u001f\u007f]/.test(text)) throw new Error('invalid_video');
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text); }
  catch { throw new Error('invalid_video'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) throw new Error('invalid_video');
  const parts = url.pathname.split('/').filter(Boolean);
  const pages = ['youtube.com','www.youtube.com','m.youtube.com'];
  const embeds = ['youtube-nocookie.com','www.youtube-nocookie.com'];
  let id: string | null = null;
  if (url.hostname === 'youtu.be' && parts.length === 1) id = parts[0];
  else if (pages.includes(url.hostname) && url.pathname === '/watch') id = url.searchParams.get('v');
  else if (parts.length === 2 && ((pages.includes(url.hostname) && ['shorts','live','embed'].includes(parts[0]))
    || (embeds.includes(url.hostname) && parts[0] === 'embed'))) id = parts[1];
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) throw new Error('invalid_video');
  return `https://www.youtube.com/watch?v=${id}`;
}

export interface DeliverySnapshot { readonly revision:number; readonly draft:DeliveryDraft }
const object = (value:unknown): Record<string,unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : null;
const minorText = (value:number) => `${Math.floor(value / 100)}.${String(value % 100).padStart(2,'0')}`;

/** Read the detail endpoint without discarding fields the editor does not understand. */
export function parseDeliverySnapshot(value:unknown): DeliverySnapshot {
  if (value === undefined || value === null) return {revision:0, draft:newDeliveryDraft()};
  const raw=object(value);
  if (!raw || Object.keys(raw).some(key => !['revision','shipping','originCountry','originCity','estimate','contact','paymentMethods','otherPaymentMethods'].includes(key))) throw new Error('invalid_response');
  const revision=raw['revision'];
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error('invalid_response');
  const shipping=raw['shipping'] == null ? null : object(raw['shipping']);
  if (raw['shipping'] != null && (!shipping || Object.keys(shipping).some(k => !['mode','countries','pickup'].includes(k)))) throw new Error('invalid_response');
  const estimate=raw['estimate'] == null ? null : object(raw['estimate']);
  if (raw['estimate'] != null && (!estimate || Object.keys(estimate).some(k => !['minCents','maxCents'].includes(k))
    || !Number.isSafeInteger(estimate['minCents']) || !Number.isSafeInteger(estimate['maxCents'])
    || (estimate['minCents'] as number)<0 || (estimate['maxCents'] as number)<(estimate['minCents'] as number)
    || (estimate['maxCents'] as number)>1_000_000_000)) throw new Error('invalid_response');
  const draft:unknown={mode:shipping?.['mode'] ?? '', countries:shipping?.['countries'] ?? [], pickup:shipping?.['pickup'] ?? false,
    originCountry:raw['originCountry'] ?? '', originCity:raw['originCity'] ?? '',
    estimateMin:estimate ? minorText(estimate['minCents'] as number) : '', estimateMax:estimate ? minorText(estimate['maxCents'] as number) : '',
    contact:raw['contact'] ?? '', paymentMethods:raw['paymentMethods'] ?? [], otherPaymentMethods:raw['otherPaymentMethods'] ?? ''};
  if (!isDeliveryDraft(draft)) throw new Error('invalid_response');
  try { deliveryTerms(draft); } catch { throw new Error('invalid_response'); }
  return {revision, draft};
}

/** Complete replacement with an independent revision; omitted optional fields are intentionally cleared. */
export function deliveryEditBody(revision:number, draft:DeliveryDraft): {expectedDeliveryRevision:number; delivery:Record<string,unknown>} {
  if (!Number.isSafeInteger(revision) || revision<0) throw new Error('invalid_response');
  const terms=deliveryTerms(draft);
  const details=(terms.delivery ?? {}) as Record<string,unknown>;
  return {expectedDeliveryRevision:revision, delivery:{shipping:terms.shipping ?? null, ...details, otherPaymentMethods:details['otherPaymentMethods'] ?? null}};
}
