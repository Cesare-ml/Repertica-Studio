/**
 * Bridge to the native Auctions connection (src-tauri/src/auction_online.rs).
 *
 * The webview never sees the Repertica access token, never chooses the server origin and never talks to the
 * network itself (CSP connect-src 'self'): it asks the native side for one artist-v1 operation at a time.
 * `invoke` is injected so the bridge is testable without Tauri.
 */
import type { HttpPort, HttpRequest, HttpResponse } from './auction-http-transport';
import { validateAuctionArtworkIdentity } from './auction-artwork-identity';

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface ConnectionStatus {
  /** The service can be reached from this build (off until Auctions and the Studio sign-in are live). */
  readonly available: boolean;
  readonly signedIn: boolean;
  readonly expiresInSeconds: number | null;
  /** Debug build pointed at local synthetic services. */
  readonly development: boolean;
  readonly signingIn: boolean;
}

const OFFLINE: ConnectionStatus = Object.freeze({ available: false, signedIn: false, expiresInSeconds: null, development: false, signingIn: false });

export function parseStatus(value: unknown): ConnectionStatus {
  const v = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!v || typeof v['available'] !== 'boolean' || typeof v['signedIn'] !== 'boolean' || typeof v['development'] !== 'boolean'
      || typeof v['signingIn'] !== 'boolean') throw new Error('invalid_response');
  const seconds = v['expiresInSeconds'];
  if (seconds !== null && (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 0)) throw new Error('invalid_response');
  return Object.freeze({ available: v['available'], signedIn: v['available'] && v['signedIn'], expiresInSeconds: seconds as number | null,
    development: v['development'], signingIn: v['signingIn'] });
}

/** Errors the native side reports instead of an HTTP answer. */
export function nativeErrorCode(error: unknown): string {
  if (typeof error === 'string' && /^[a-z_]{3,40}$/.test(error)) return error;
  if (error instanceof Error && /^[a-z_]{3,40}$/.test(error.message)) return error.message;
  return 'native_unavailable';
}

/** Fail closed if capability is missing, malformed, or the server cannot confirm it. */
export function parseTestCapability(result: HttpResponse): boolean {
  if (result.status === 401) throw new Error('sign_in_required');
  if (result.status !== 200 || result.body === null || typeof result.body !== 'object' || Array.isArray(result.body))
    throw new Error('test_auction_capability_unavailable');
  const allowed = (result.body as Record<string, unknown>)['canTestAuctions'];
  if (typeof allowed !== 'boolean') throw new Error('test_auction_capability_unavailable');
  return allowed;
}

function parseUpload(result: unknown): { status: number; imageId: string | null; error: string | null } {
  const value = result as { status?: unknown; body?: unknown } | null;
  if (!value || typeof value.status !== 'number' || !Number.isInteger(value.status)) throw new Error('invalid_response');
  const body = value.body !== null && typeof value.body === 'object' && !Array.isArray(value.body) ? value.body as Record<string, unknown> : {};
  const id = body['imageId'];
  const imageId = value.status === 201 && typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) ? id : null;
  const code = body['error'];
  return { status:value.status, imageId, error:typeof code === 'string' && /^[a-z_]{3,64}$/.test(code) ? code : null };
}

export function createNativeConnection(invoke: Invoke) {
  return Object.freeze({
    async status(): Promise<ConnectionStatus> {
      try { return parseStatus(await invoke('auction_connection_status')); } catch { return OFFLINE; }
    },
    /** Opens the system browser on the Repertica sign-in; resolves when the browser comes back (max 5 minutes). */
    async signIn(): Promise<ConnectionStatus> {
      try { return parseStatus(await invoke('auction_sign_in')); }
      catch (error) { throw new Error(nativeErrorCode(error)); }
    },
    async signOut(): Promise<ConnectionStatus> {
      try { return parseStatus(await invoke('auction_sign_out')); }
      catch (error) { throw new Error(nativeErrorCode(error)); }
    },
    /** Opens the fixed management console, never an address or credential supplied by the webview. */
    async openManagement(): Promise<void> {
      try { await invoke('auction_open_management'); }
      catch (error) { throw new Error(nativeErrorCode(error)); }
    },
    async openSharing(auctionId:string):Promise<void> {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(auctionId)) throw new Error('invalid_auction');
      try { await invoke('auction_open_sharing',{auctionId}); }
      catch(error) { throw new Error(nativeErrorCode(error)); }
    },
    async openTelegram(url:string):Promise<void> {
      try { await invoke('auction_open_telegram',{url}); }
      catch(error) { throw new Error(nativeErrorCode(error)); }
    },
    /** Uploads the main image of an archive artwork, re-encoded natively without metadata (staged on the server
     * for 24 hours). A native error (string) is thrown as is: no image, invalid image, network. */
    async uploadArtworkImage(artworkId: string, expectedDigest?: string, context?:{nativeRevision:number;accountBinding:string}): Promise<{ status: number; imageId: string | null; error: string | null }> {
      return parseUpload(await invoke('auction_upload_artwork_image', {
        artworkId, ...(expectedDigest ? { expectedDigest } : {}),
        ...(context ? {expectedSessionRevision:context.nativeRevision,expectedAccountBinding:context.accountBinding} : {}),
      }));
    },
    /** Native archive resolves the UUID and, only when present, its Online mapping. */
    async artworkIdentity(artworkId:string):Promise<{localId:string;onlineId:string|null}> {
      return validateAuctionArtworkIdentity(await invoke('auction_artwork_identity',{artworkId}),artworkId);
    },
    /** Upload only a gallery photo belonging to the explicitly selected local artwork. */
    async uploadGalleryImage(artworkId: string, imageId: string, expectedDigest: string, nativeRevision:number, accountBinding:string): Promise<{ status:number; imageId:string|null; error:string|null }> {
      return parseUpload(await invoke('auction_upload_gallery_image', { artworkId, imageId, expectedDigest, expectedSessionRevision:nativeRevision, expectedAccountBinding:accountBinding }));
    },
    /** HttpPort for createArtistV1Transport. A native error means the answer is lost or never sent. */
    port: (async (request: HttpRequest): Promise<HttpResponse> => {
      const args:Record<string,unknown> = {
        method: request.method, path: request.path, body: request.body ?? null,
        idempotencyKey: request.headers['Idempotency-Key'] ?? null,
      };
      if (request.expectedSessionRevision !== undefined) args['expectedSessionRevision']=request.expectedSessionRevision;
      if (request.expectedAccountBinding !== undefined) args['expectedAccountBinding']=request.expectedAccountBinding;
      const result = await invoke('auction_api_request', args) as { status?: unknown; body?: unknown } | null;
      if (!result || typeof result.status !== 'number' || !Number.isInteger(result.status)) throw new Error('invalid_response');
      return { status: result.status, body: result.body ?? null };
    }) satisfies HttpPort,
  });
}
export type NativeConnection = ReturnType<typeof createNativeConnection>;
