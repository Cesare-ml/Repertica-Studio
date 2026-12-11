/** Currencies currently accepted by the Auctions service; every amount is in hundredths. */
export const AUCTION_CURRENCIES = ['EUR', 'USD', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN'] as const;
export type AuctionCurrency = typeof AUCTION_CURRENCIES[number];

export function isAuctionCurrency(value: unknown): value is AuctionCurrency {
  return typeof value === 'string' && (AUCTION_CURRENCIES as readonly string[]).includes(value);
}

/** Old services omit the list. Never enable a currency the service has not advertised. */
export function advertisedAuctionCurrencies(value: unknown): AuctionCurrency[] {
  if (!Array.isArray(value) || !value.every(code => typeof code === 'string')) return ['EUR'];
  return AUCTION_CURRENCIES.filter(code => code === 'EUR' || value.includes(code));
}

export function formatAuctionAmount(cents: number, currency: AuctionCurrency, language: string): string {
  const locales: Record<string, string> = { it: 'it-IT', en: 'en-GB', es: 'es-ES', fr: 'fr-FR', de: 'de-DE' };
  return new Intl.NumberFormat(locales[language] ?? 'en-GB', {
    style: 'currency', currency, currencyDisplay: currency === 'EUR' ? 'symbol' : 'code',
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(cents / 100);
}
