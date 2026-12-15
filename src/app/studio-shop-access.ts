/** Display only a plain host name. It never determines the preview endpoint. */
export function shopHeading(domain: unknown): string {
  const fallback = 'Il mio negozio';
  if (typeof domain !== 'string' || domain.length > 253) return fallback;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    ? domain : fallback;
}

export { SessionMenuAccess as StudioShopAccess } from './session-menu-access';
