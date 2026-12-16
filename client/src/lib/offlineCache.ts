import type { RoomSummary, SavedAnnotation, SessionInfo } from '@fauve/shared';

const LEGACY_DB_NAME = 'fauve-offline-v1';
const DB_NAME = 'fauve-offline-v2';
const DB_VERSION = 1;
const SESSION_HINT_KEY = 'fauve_offline_session';

export interface CachedRoomRecord {
  cacheKey: string;
  ownerKey: string;
  room: RoomSummary;
  updatedAt: number;
}

export interface CachedAnnotationRecord {
  cacheKey: string;
  ownerKey: string;
  id: string;
  roomId: string;
  annotation: SavedAnnotation;
  previewDataUrl: string | null;
  updatedAt: number;
}

export function makeOfflineCacheKey(ownerKey: string, id: string): string {
  return `${ownerKey}::${id}`;
}

function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

export function saveOfflineSessionHint(session: SessionInfo): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(SESSION_HINT_KEY, JSON.stringify(session));
  } catch {
    // ignore quota errors
  }
}

export function loadOfflineSessionHint(): SessionInfo | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SESSION_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionInfo;
    if (!parsed || typeof parsed.memberKey !== 'string' || typeof parsed.displayName !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearOfflineSessionHint(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(SESSION_HINT_KEY);
  } catch {
    // ignore
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;
const annotationCacheSeq = new Map<string, number>();
let cacheEpoch = 0;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('rooms')) {
        const roomStore = db.createObjectStore('rooms', { keyPath: 'cacheKey' });
        roomStore.createIndex('by_owner', 'ownerKey', { unique: false });
      }
      if (!db.objectStoreNames.contains('annotations')) {
        const annStore = db.createObjectStore('annotations', { keyPath: 'cacheKey' });
        annStore.createIndex('by_owner', 'ownerKey', { unique: false });
        annStore.createIndex('by_owner_room', ['ownerKey', 'roomId'], { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

async function fetchPreviewAsDataUrl(previewUrl: string): Promise<string | null> {
  try {
    const res = await fetch(previewUrl, { credentials: 'include' });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export async function cacheRoomForOffline(ownerKey: string, room: RoomSummary): Promise<void> {
  if (!ownerKey) return;
  const startEpoch = cacheEpoch;
  try {
    const db = await openDb();
    if (cacheEpoch !== startEpoch) return;
    await new Promise<void>((resolve) => {
      const tx = db.transaction('rooms', 'readwrite');
      tx.objectStore('rooms').put({
        cacheKey: makeOfflineCacheKey(ownerKey, room.id),
        ownerKey,
        room,
        updatedAt: Date.now(),
      } satisfies CachedRoomRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore IndexedDB errors in restricted contexts
  }
}

export async function cacheAnnotationsForOffline(
  ownerKey: string,
  roomId: string,
  annotations: SavedAnnotation[]
): Promise<void> {
  if (!ownerKey) return;
  const startEpoch = cacheEpoch;
  const seqKey = makeOfflineCacheKey(ownerKey, roomId);
  const seq = (annotationCacheSeq.get(seqKey) ?? 0) + 1;
  annotationCacheSeq.set(seqKey, seq);

  try {
    const db = await openDb();
    // Pre-fetch previews before opening write transaction
    const existingAll = await getCachedAnnotations(ownerKey, roomId);
    const existingPreviewMap = new Map(
      existingAll.map((item) => [item.id, item.previewDataUrl])
    );

    const enriched: CachedAnnotationRecord[] = [];
    for (const ann of annotations) {
      if (cacheEpoch !== startEpoch || annotationCacheSeq.get(seqKey) !== seq) {
        return;
      }
      let dataUrl = existingPreviewMap.get(ann.id) ?? null;
      if (!dataUrl && ann.previewUrl) {
        dataUrl = await fetchPreviewAsDataUrl(ann.previewUrl);
      }
      enriched.push({
        cacheKey: makeOfflineCacheKey(ownerKey, ann.id),
        ownerKey,
        id: ann.id,
        roomId,
        annotation: ann,
        previewDataUrl: dataUrl,
        updatedAt: Date.now(),
      });
    }

    if (cacheEpoch !== startEpoch || annotationCacheSeq.get(seqKey) !== seq) {
      return; // A newer write, room deletion, or logout clear supersedes this one
    }

    await new Promise<void>((resolve) => {
      const tx = db.transaction('annotations', 'readwrite');
      const store = tx.objectStore('annotations');
      const index = store.index('by_owner_room');
      const existingKeysReq = index.getAllKeys([ownerKey, roomId]);
      existingKeysReq.onsuccess = () => {
        for (const key of existingKeysReq.result) {
          store.delete(key);
        }
        for (const rec of enriched) {
          store.put(rec);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function pruneCachedRooms(ownerKey: string, activeRoomIds: string[]): Promise<void> {
  if (!ownerKey) return;
  try {
    const activeSet = new Set(activeRoomIds);
    const cached = await getCachedRooms(ownerKey);
    for (const rec of cached) {
      if (!activeSet.has(rec.room.id)) {
        await removeRoomFromOfflineCache(ownerKey, rec.room.id);
      }
    }
  } catch {
    // ignore
  }
}

export async function getCachedRooms(ownerKey: string): Promise<CachedRoomRecord[]> {
  if (!ownerKey) return [];
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction('rooms', 'readonly');
      const index = tx.objectStore('rooms').index('by_owner');
      const req = index.getAll(ownerKey);
      req.onsuccess = () => {
        const list = (req.result as CachedRoomRecord[]) ?? [];
        list.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function getCachedAnnotations(
  ownerKey: string,
  roomId: string
): Promise<CachedAnnotationRecord[]> {
  if (!ownerKey) return [];
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction('annotations', 'readonly');
      const index = tx.objectStore('annotations').index('by_owner_room');
      const req = index.getAll([ownerKey, roomId]);
      req.onsuccess = () => {
        const list = (req.result as CachedAnnotationRecord[]) ?? [];
        list.sort((a, b) => b.annotation.createdAt - a.annotation.createdAt);
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function removeRoomFromOfflineCache(
  ownerKey: string,
  roomId: string
): Promise<void> {
  if (!ownerKey || !roomId) return;
  const seqKey = makeOfflineCacheKey(ownerKey, roomId);
  annotationCacheSeq.set(seqKey, (annotationCacheSeq.get(seqKey) ?? 0) + 1);
  try {
    if (typeof indexedDB === 'undefined') return;
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(['rooms', 'annotations'], 'readwrite');
      tx.objectStore('rooms').delete(makeOfflineCacheKey(ownerKey, roomId));
      const annStore = tx.objectStore('annotations');
      const aReq = annStore.index('by_owner_room').getAllKeys([ownerKey, roomId]);
      aReq.onsuccess = () => {
        for (const key of aReq.result) annStore.delete(key);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore cleanup failures
  }
}

export async function clearOfflineCache(ownerKey?: string): Promise<void> {
  cacheEpoch += 1;
  try {
    if (typeof indexedDB !== 'undefined') {
      if (!ownerKey) {
        indexedDB.deleteDatabase(LEGACY_DB_NAME);
      }
      const db = await openDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(['rooms', 'annotations'], 'readwrite');
        const roomStore = tx.objectStore('rooms');
        const annStore = tx.objectStore('annotations');

        if (!ownerKey) {
          roomStore.clear();
          annStore.clear();
        } else {
          const rReq = roomStore.index('by_owner').getAllKeys(ownerKey);
          rReq.onsuccess = () => {
            for (const key of rReq.result) roomStore.delete(key);
          };
          const aReq = annStore.index('by_owner').getAllKeys(ownerKey);
          aReq.onsuccess = () => {
            for (const key of aReq.result) annStore.delete(key);
          };
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    }
  } catch {
    // ignore cleanup failures
  }
}
