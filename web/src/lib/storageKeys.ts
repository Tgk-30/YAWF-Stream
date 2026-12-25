// localStorage keys for device-local preferences.
//
// Builds from before the YAWF Stream rename saved these under the old product
// prefix. readStoredItem() moves such a value to its current key the first time
// it is read, so an existing install keeps its settings and remembered server.
// docs/LEGACY_NAMES.md lists every pre-rename name that is still read. Keep
// this module small: it is part of the initial bundle.

export const SETTINGS_STORAGE_KEY = "yawf-stream.settings.v1";
export const SERVER_URL_STORAGE_KEY = "yawf-stream.server.url";
export const SERVER_FOLLOW_STORAGE_KEY = "yawf-stream.server.follow";

// "yawf-stream." is 12 characters; the rest of the key is the same before and after.
const preRenameKey = (key: string) => "debridstreamer." + key.slice(12);

/** Reads `key`, first moving a value saved under its pre-rename key. Storage
 * errors propagate exactly as `getItem` would throw them. */
export function readStoredItem(key: string): string | null {
  const store = globalThis.localStorage;
  if (store == null) return null;
  const current = store.getItem(key);
  if (current != null) return current;
  const old = preRenameKey(key);
  const legacy = store.getItem(old);
  if (legacy != null) {
    try {
      store.setItem(key, legacy);
      store.removeItem(old);
    } catch {
      // A full or read-only store keeps the old copy, which is still read here.
    }
  }
  return legacy;
}

/** Writes `key`, or removes it when `value` is null, and drops any pre-rename
 * copy so an old value can never be read back. */
export function writeStoredItem(key: string, value: string | null): void {
  const store = globalThis.localStorage;
  if (store == null) return;
  if (value == null) store.removeItem(key);
  else store.setItem(key, value);
  const old = preRenameKey(key);
  if (store.getItem(old) != null) store.removeItem(old);
}
