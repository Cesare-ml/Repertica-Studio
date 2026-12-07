import { api } from './api';
import { readSnapshot, snapshotFromOperations, type ArtworkDimensions, type EditorSnapshot } from './image-edit';
import type { EditOperation, MediaDetail, PhotoCameraMetadata, PreviewData } from './models';

export interface MediaEditSession {
  sourceRevisionId: string;
  expectedRevisionId: string;
  originalRevisionId: string;
  source: PreviewData;
  snapshot: EditorSnapshot | null;
  cameraMetadata: PhotoCameraMetadata | null;
  legacyRecovery: { snapshot: EditorSnapshot; sources: { id: string; number: number; original: boolean }[] } | null;
}

export async function openMediaEditSession(mediaId: string, dimensions?: ArtworkDimensions | null, supplied?: MediaDetail): Promise<MediaEditSession> {
  const detail = supplied ?? await api.mediaDetail(mediaId);
  const current = detail.revisions.find(revision => revision.id === detail.item.current_revision_id);
  if (!current) throw new Error('Versione corrente non trovata');
  const original = detail.revisions.find(revision => revision.kind === 'ORIGINAL') ?? current;
  let sourceRevisionId = current.id;
  let snapshot: EditorSnapshot | null = null;
  let legacyRecovery: MediaEditSession['legacyRecovery'] = null;
  if (current.operations_json) {
    try {
      const saved: unknown = JSON.parse(current.operations_json);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        const recipe = saved as { version?: number; source_revision_id?: string; snapshot?: unknown };
        const restored = readSnapshot(recipe.snapshot, dimensions);
        if (recipe.version === 2 && restored && recipe.source_revision_id !== current.id && detail.revisions.some(revision => revision.id === recipe.source_revision_id)) {
          sourceRevisionId = recipe.source_revision_id!;
          snapshot = restored;
        }
      } else if (Array.isArray(saved)) {
        const restored = snapshotFromOperations(saved as EditOperation[], dimensions);
        if (restored && current.number === 2 && original.kind === 'ORIGINAL' && original.id !== current.id) { sourceRevisionId = original.id; snapshot = restored; }
        else if (restored) {
          legacyRecovery = { snapshot: restored, sources: detail.revisions.filter(revision => revision.number < current.number)
            .map(revision => ({ id: revision.id, number: revision.number, original: revision.kind === 'ORIGINAL' })) };
        }
      }
    } catch { /* Older or unreadable recipes remain available as image versions. */ }
  }
  const [source, cameraMetadata] = await Promise.all([
    api.mediaPreview(mediaId, 2400, null, sourceRevisionId),
    current.kind === 'ORIGINAL' && !snapshot ? api.mediaCameraMetadata(mediaId, sourceRevisionId).catch(() => null) : Promise.resolve(null),
  ]);
  return {
    sourceRevisionId,
    expectedRevisionId: current.id,
    originalRevisionId: original.id,
    source,
    snapshot,
    cameraMetadata,
    legacyRecovery,
  };
}

export async function recoverLegacyEdit(mediaId: string, session: MediaEditSession, sourceRevisionId: string): Promise<MediaEditSession> {
  const recovery = session.legacyRecovery;
  if (!recovery || !recovery.sources.some(source => source.id === sourceRevisionId)) throw new Error('Versione sorgente non trovata');
  return { ...session, sourceRevisionId, snapshot: recovery.snapshot, legacyRecovery: null, cameraMetadata: null,
    source: await api.mediaPreview(mediaId, 2400, null, sourceRevisionId) };
}

export async function restartMediaEdit(mediaId: string, session: MediaEditSession): Promise<MediaEditSession> {
  return { ...session, sourceRevisionId: session.originalRevisionId, snapshot: null, cameraMetadata: null,
    source: await api.mediaPreview(mediaId, 2400, null, session.originalRevisionId) };
}
