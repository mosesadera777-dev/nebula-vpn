"use client";

/**
 * WireGuard private keys live only in this browser's localStorage, keyed by device id.
 * Exposed as an external store for React's useSyncExternalStore.
 */
const STORAGE_KEY = "nebula.wg-private-keys.v1";
const EMPTY: Readonly<Record<string, string>> = Object.freeze({});
let cache: Record<string, string> | null = null;
const listeners = new Set<() => void>();

function read(): Record<string, string> {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    cache = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    cache = {};
  }
  return cache!;
}

function write(next: Record<string, string>) {
  cache = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage full or disabled: keys stay in memory for this tab */
  }
  listeners.forEach((l) => l());
}

function onStorage(e: StorageEvent) {
  if (e.key === STORAGE_KEY) {
    cache = null;
    listeners.forEach((l) => l());
  }
}

export const keyStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) window.removeEventListener("storage", onStorage);
    };
  },
  getSnapshot: () => read(),
  getServerSnapshot: () => EMPTY as Record<string, string>,
  save(deviceId: string, privateKey: string) {
    write({ ...read(), [deviceId]: privateKey });
  },
  forget(deviceId: string) {
    const next = { ...read() };
    delete next[deviceId];
    write(next);
  },
};
