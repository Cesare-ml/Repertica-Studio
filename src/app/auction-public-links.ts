import type { AuctionSummary } from './auction-contract';

export const PUBLIC_AUCTIONS_ORIGIN = 'https://auctions.repertica.com';

export interface AuctionPublicLink {
  readonly channel: 'personal' | 'repertica';
  readonly url: string;
}

/** Use the issued slug and published channels, including the personal site's legacy-route redirect. */
export function auctionPublicLinks(auction: AuctionSummary, lang: 'it' | 'en', development: boolean): AuctionPublicLink[] {
  if (auction.test || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(auction.slug)) return [];
  const section = `/${lang}/${lang === 'it' ? 'aste' : 'auctions'}`;
  const slug = encodeURIComponent(auction.slug);
  const links: AuctionPublicLink[] = [];
  if (auction.personalSite) {
    links.push({ channel: 'personal', url: `https://${auction.personalSite.host}${section}?auction=${slug}` });
  }
  if (auction.personalSite?.alsoRepertica !== false) {
    links.push({ channel: 'repertica', url: `${development ? '' : PUBLIC_AUCTIONS_ORIGIN}${section}/${slug}` });
  }
  return links;
}
