/**
 * Price of an artwork:
 *  - a fixed price set by hand always wins;
 *  - then the artwork's own coefficient: width × height × rate per cm² × coefficient;
 *  - otherwise the method chosen for the artwork, or the studio's default one: the same surface formula
 *    with the artist's coefficient (as in the Gestionale Opere), or hours of work × value of one hour.
 * An artwork that only follows a "work time" default but has no hours (or no value per hour) keeps its
 * coefficient price. Amounts are in cents. This mirrors `labor_time::price` in the native code.
 */
export type PriceMethod = 'coefficient' | 'time';
export interface PriceRules {
  /** Rate per square centimetre, in cents (16 = 0,16 €). */
  rateCm2Cents: number;
  artistCoefficient: number;
  /** Value of one hour of work in the studio settings, in cents (0 or missing: not set). */
  hourlyRateCents?: number;
  /** Method that pre-calculates the price (missing: coefficient). */
  defaultMethod?: PriceMethod;
}
/** Working time recorded on one artwork. */
export interface ArtworkLabor {
  work_hours: number | null;
  /** Value of one hour for this artwork instead of the studio's one. */
  hourly_rate_override_cents: number | null;
  /** Method chosen for this artwork (null: the studio's default). */
  price_method: PriceMethod | null;
}
export type PriceSource = 'fixed' | 'own' | 'artist' | 'time';
export interface Price {
  /** null when the data the method needs is missing. */
  cents: number | null;
  source: PriceSource;
  /** Coefficient that was (or would be) applied. */
  coefficient: number;
  /** For a time price: the value of one hour that applies (null: none set). */
  hourlyRateCents?: number | null;
  /** The default method is work time, but this missing value made the coefficient apply instead. */
  timeMissing?: 'hours' | 'rate';
}
/**
 * How the price of one artwork is set: following the studio's default ('auto'), explicitly with the
 * artist's coefficient or with work time (when that is not the default), with its own coefficient, or fixed.
 */
export type PriceMode = 'auto' | 'artist' | 'time' | 'coefficient' | 'fixed';

/** Sizes used to show what a coefficient means (width × height in cm). */
export const EXAMPLE_SIZES: readonly { width: number; height: number }[] = [{ width: 30, height: 40 }, { width: 90, height: 120 }];

export const MAX_HOURS = 100_000;
export const MAX_HOURLY_RATE_CENTS = 100_000_000;
const MAX_PRICE_CENTS = 100_000_000_000;

const valid = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100_000;
export const validHours = (n: number | null | undefined): n is number => valid(n);
export const validHourlyRate = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_HOURLY_RATE_CENTS;
const present = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;
const validFixed = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_PRICE_CENTS;

/** Hours × value of one hour, or null when either is invalid or the total is absurd. */
export function timePriceCents(hours: number | null | undefined, hourlyRateCents: number | null | undefined): number | null {
  if (!validHours(hours) || !validHourlyRate(hourlyRateCents)) return null;
  const cents = hours * hourlyRateCents;
  return Number.isFinite(cents) && cents <= MAX_PRICE_CENTS ? Math.round(cents) : null;
}

/** What each hour is worth at a price set by hand. */
export function valuePerHourCents(priceCents: number | null | undefined, hours: number | null | undefined): number | null {
  if (typeof priceCents !== 'number' || !Number.isFinite(priceCents) || priceCents < 0 || !validHours(hours)) return null;
  const cents = Math.round(priceCents / hours);
  return Number.isFinite(cents) ? cents : null;
}

/** The value of one hour that applies to an artwork: its own, otherwise the studio's (null: none set). */
export function hourlyRateFor(rules: PriceRules, ownRateCents: number | null | undefined): number | null {
  if (present(ownRateCents)) return ownRateCents;
  return rules.hourlyRateCents ? rules.hourlyRateCents : null;
}

export function priceOf(width: number | null | undefined, height: number | null | undefined, rules: PriceRules,
  ownCoefficient: number | null | undefined, fixedPriceCents: number | null | undefined, labor?: Partial<ArtworkLabor>): Price {
  const own = ownCoefficient ?? null;
  const coefficient = own ?? rules.artistCoefficient;
  // An explicitly stored but invalid value must not fall through to another method.
  if (present(fixedPriceCents)) {
    return { cents: validFixed(fixedPriceCents) ? fixedPriceCents : null, source: 'fixed', coefficient };
  }
  let timeMissing: Price['timeMissing'];
  if (own === null && (labor?.price_method ?? rules.defaultMethod ?? 'coefficient') === 'time') {
    const hours = labor?.work_hours;
    const rate = hourlyRateFor(rules, labor?.hourly_rate_override_cents);
    if ((present(hours) && rate !== null) || labor?.price_method === 'time') {
      return { cents: timePriceCents(hours, rate), source: 'time', coefficient, hourlyRateCents: rate };
    }
    timeMissing = present(hours) ? 'rate' : 'hours';
  }
  const source: PriceSource = own !== null ? 'own' : 'artist';
  const result: Price = { cents: null, source, coefficient, ...(timeMissing ? { timeMissing } : {}) };
  if (!valid(width) || !valid(height) || !valid(coefficient)
    || !Number.isSafeInteger(rules.rateCm2Cents) || rules.rateCm2Cents < 0 || rules.rateCm2Cents > 100_000) return result;
  const cents = width * height * rules.rateCm2Cents * coefficient;
  return { ...result, cents: Number.isFinite(cents) && cents >= 0 && cents <= MAX_PRICE_CENTS ? Math.round(cents) : null };
}

/** Which way of setting the price an artwork currently uses. */
export function priceModeOf(ownCoefficient: number | null | undefined, fixedPriceCents: number | null | undefined,
  method: PriceMethod | null = null, defaultMethod: PriceMethod = 'coefficient'): PriceMode {
  if (present(fixedPriceCents)) return 'fixed';
  if (present(ownCoefficient)) return 'coefficient';
  if (method === null || method === defaultMethod) return 'auto';
  return method === 'time' ? 'time' : 'artist';
}

/** Price of a standard size for a coefficient, to show what the coefficient does. */
export function examplePriceCents(size: { width: number; height: number }, rules: PriceRules, coefficient: number): number | null {
  if (!valid(coefficient)) return null;
  return priceOf(size.width, size.height, { ...rules, artistCoefficient: coefficient, defaultMethod: 'coefficient' }, null, null).cents;
}

export interface PriceFields { artist_coefficient_override: number | null; fixed_price_cents: number | null; price_method: PriceMethod | null; }
/**
 * Values to store for the chosen mode, or an error message (Italian interface string) when the input is
 * incomplete. `stored` is the method already saved on the artwork: following the default keeps it when
 * it names that same method, so opening and saving an artwork changes nothing.
 */
export function priceFieldsFor(mode: PriceMode, ownCoefficient: number | null, fixedPriceCents: number | null,
  stored: PriceMethod | null = null, defaultMethod: PriceMethod = 'coefficient'): PriceFields | { error: string } {
  if (mode === 'coefficient') {
    return valid(ownCoefficient) ? { artist_coefficient_override: ownCoefficient, fixed_price_cents: null, price_method: null }
      : { error: 'Inserisci un coefficiente maggiore di zero oppure scegli un altro modo di calcolare il prezzo' };
  }
  if (mode === 'fixed') {
    return validFixed(fixedPriceCents)
      ? { artist_coefficient_override: null, fixed_price_cents: fixedPriceCents, price_method: null }
      : { error: 'Inserisci il prezzo fisso oppure scegli un altro modo di calcolare il prezzo' };
  }
  const price_method: PriceMethod | null = mode === 'time' ? 'time' : mode === 'artist' ? 'coefficient'
    : stored === defaultMethod ? stored : null;
  return { artist_coefficient_override: null, fixed_price_cents: null, price_method };
}

/** Why the working time typed in the artwork form cannot be saved (Italian interface string), or null. */
export function laborInputError(mode: PriceMode, labor: Pick<ArtworkLabor, 'work_hours' | 'hourly_rate_override_cents'>,
  rules: PriceRules): string | null {
  if (present(labor.work_hours) && !validHours(labor.work_hours)) return 'Le ore di lavoro devono essere un numero maggiore di zero';
  if (present(labor.hourly_rate_override_cents) && !validHourlyRate(labor.hourly_rate_override_cents)) {
    return 'Il valore di un’ora di lavoro deve essere maggiore di zero';
  }
  if (mode !== 'time') return null;
  if (!present(labor.work_hours)) return 'Inserisci le ore di lavoro oppure scegli un altro modo di calcolare il prezzo';
  if (hourlyRateFor(rules, labor.hourly_rate_override_cents) === null) {
    return 'Indica il valore di un’ora di lavoro, nell’opera o nelle impostazioni';
  }
  return null;
}

/** The selected editor mode is authoritative, even with missing or malformed input. */
export function draftPriceFor(mode: PriceMode, width: number | null | undefined, height: number | null | undefined,
  rules: PriceRules, ownCoefficient: number | null, fixedPriceCents: number | null, labor?: Partial<ArtworkLabor>): Price {
  const fields = priceFieldsFor(mode, ownCoefficient, fixedPriceCents, labor?.price_method ?? null, rules.defaultMethod ?? 'coefficient');
  if ('error' in fields) {
    return { cents: null, source: mode === 'fixed' ? 'fixed' : 'own', coefficient: ownCoefficient ?? rules.artistCoefficient };
  }
  return priceOf(width, height, rules, fields.artist_coefficient_override, fields.fixed_price_cents,
    { ...labor, price_method: fields.price_method });
}

/** Validate euro input before rounding, including negative sub-cent amounts. */
export function fixedPriceCentsFromEuros(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_PRICE_CENTS / 100) return null;
  const cents = Math.round(value * 100);
  return validFixed(cents) ? cents : null;
}
