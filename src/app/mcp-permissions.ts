import type { McpPermissions } from './models';

/** Additional access starts off; basic archive browsing remains available. */
export function readOnlyMcpPermissions(): McpPermissions {
  return { mode: 'read_only', allow_artworks: false, allow_collectors: false,
    allow_contacts: false, allow_sales: false, allow_certificates: false, allow_photos: false,
    allow_mail_read: false, allow_mail_send: false, allow_analysis_save: false };
}

/** Analyses are automatic; other changes and email require human approval. */
export function allMcpPermissions(): McpPermissions {
  return { mode: 'review', allow_artworks: true, allow_collectors: true,
    allow_contacts: true, allow_sales: true, allow_certificates: true, allow_photos: true,
    allow_mail_read: true, allow_mail_send: true, allow_analysis_save: true };
}

export function enablesDirectWrites(draft: McpPermissions, current: McpPermissions): boolean {
  return draft.mode === 'direct' && (current.mode !== 'direct' ||
    (draft.allow_artworks && !current.allow_artworks) ||
    (draft.allow_collectors && !current.allow_collectors) ||
    (draft.allow_contacts && !current.allow_contacts));
}
