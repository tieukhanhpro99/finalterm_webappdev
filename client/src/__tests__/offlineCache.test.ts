import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SessionInfo } from '@fauve/shared';
import {
  clearOfflineSessionHint,
  loadOfflineSessionHint,
  makeOfflineCacheKey,
  saveOfflineSessionHint,
} from '../lib/offlineCache.js';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('Per-Account Offline Cache Scoping & Session Hint', () => {
  it('isolates cache keys by ownerKey even for identical room or annotation IDs', () => {
    const keyUserA = makeOfflineCacheKey('user:alice', 'room-123');
    const keyUserB = makeOfflineCacheKey('user:bob', 'room-123');
    assert.notEqual(keyUserA, keyUserB);
    assert.equal(keyUserA, 'user:alice::room-123');
    assert.equal(keyUserB, 'user:bob::room-123');
  });

  it('saves, loads, and clears offline session hint cleanly on logout', () => {
    const originalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
    });

    try {
      const aliceSession: SessionInfo = {
        role: 'host',
        memberKey: 'user:alice',
        displayName: 'Alice',
        userId: 'alice-id',
      };
      saveOfflineSessionHint(aliceSession);
      const loaded = loadOfflineSessionHint();
      assert.equal(loaded?.memberKey, 'user:alice');
      assert.equal(loaded?.displayName, 'Alice');

      clearOfflineSessionHint();
      assert.equal(loadOfflineSessionHint(), null);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalStorage,
        configurable: true,
      });
    }
  });
});
