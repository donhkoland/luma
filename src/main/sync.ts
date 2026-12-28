/**
 * Optional settings sync. Disabled: there is no endpoint, no credentials and no network permission
 * until a provider is configured and verified. Only the keys below may ever leave the device.
 */
export const SYNC_KEYS = ['shortcuts', 'panels', 'exportSettings', 'overlay', 'copyGroups', 'presetUser', 'ownPresets'] as const;
export type SyncKey = (typeof SYNC_KEYS)[number];
export interface SyncDocument { schema: 1; device: string; updated: number; entries: Partial<Record<SyncKey, { value: unknown; updated: number }>> }
export interface SyncProvider {
  /** Must confirm identity and permissions before the feature can be switched on. */
  verify(): Promise<boolean>;
  pull(): Promise<SyncDocument | null>;
  push(doc: SyncDocument): Promise<void>;
}

const FORBIDDEN = /data:image|base64,|\\u0000|\.(jpe?g|png|tiff?|webp|avif|heic|dng|nef|cr[23]|arw|raf)\b|^[a-z]:\\|^\/(users|home|volumes)\//i;
/** Allowlist first, then a content check: file paths and image data are refused, not trimmed. */
export const buildDocument = (device: string, values: Partial<Record<string, { value: unknown; updated: number }>>): SyncDocument => {
  const doc: SyncDocument = { schema: 1, device, updated: Date.now(), entries: {} };
  const walk = (v: unknown, at: string): void => {
    if (typeof v === 'string' && FORBIDDEN.test(v)) throw new Error(`Sync refused: ${at} refers to a file or image`);
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) throw new Error(`Sync refused: ${at} contains binary data`);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  for (const k of SYNC_KEYS) { const e = values[k]; if (e) { walk(e.value, k); doc.entries[k] = e; } }
  return doc;
};
/** Last writer wins per entry, never per document. */
export const merge = (a: SyncDocument, b: SyncDocument): SyncDocument => {
  const out: SyncDocument = { ...a, updated: Math.max(a.updated, b.updated), entries: { ...a.entries } };
  for (const k of SYNC_KEYS) { const x = a.entries[k], y = b.entries[k]; if (y && (!x || y.updated > x.updated)) out.entries[k] = y; }
  return out;
};
export class Sync {
  private provider: SyncProvider | null = null;
  get available(): boolean { return this.provider !== null; }
  async configure(p: SyncProvider): Promise<boolean> { if (!(await p.verify())) return false; this.provider = p; return true; }
}
