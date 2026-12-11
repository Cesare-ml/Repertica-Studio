import type { AuctionSummary } from './auction-contract';

export const PUBLIC_AUCTIONS_ORIGIN = 'https://auctions.repertica.com';

export interface AuctionPublicLink {
  readonly channel: 'personal' | 'repertica';
  readonly url: string;
}

/** Use the issued slug and published channels, including the personal site's legacy-route redirect. */
export function auctionPublicLinks(auction: AuctionSummary, lang: 'it' | 'en' | 'es' | 'fr', development: boolean): AuctionPublicLink[] {
  if (auction.test || auction.publicVisibility?.removed ||
      (['awarded','not_awarded'].includes(auction.state) && auction.publicVisibility?.public === false) ||
      (auction.state && !['upcoming','live','ended','awarded','not_awarded'].includes(auction.state)) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(auction.slug)) return [];
  const section = `/${lang}/${({it:'aste',en:'auctions',es:'subastas',fr:'encheres'} as const)[lang]}`;
  const personalSection = lang === 'it' ? '/it/aste' : '/en/auctions';
  const slug = encodeURIComponent(auction.slug);
  const links: AuctionPublicLink[] = [];
  if (auction.personalSite) {
    links.push({ channel: 'personal', url: `https://${auction.personalSite.host}${personalSection}?auction=${slug}` });
  }
  if (auction.personalSite?.alsoRepertica !== false) {
    links.push({ channel: 'repertica', url: `${development ? '' : PUBLIC_AUCTIONS_ORIGIN}${section}/${slug}` });
  }
  return links;
}

/** Repertica resolves this link to the visitor's language; personal sites have separate routes. */
export function automaticAuctionLink(auction:AuctionSummary,development:boolean):string | null {
  const link=auctionPublicLinks(auction,'en',development).find(item=>item.channel==='repertica');
  return link ? `${development ? '' : PUBLIC_AUCTIONS_ORIGIN}/a/${encodeURIComponent(auction.slug)}` : null;
}
