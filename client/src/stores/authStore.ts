import { create } from 'zustand';
import type { SessionInfo } from '@fauve/shared';
import { ApiError, api } from '../lib/api.js';
import {
  clearOfflineCache,
  clearOfflineSessionHint,
  loadOfflineSessionHint,
  saveOfflineSessionHint,
} from '../lib/offlineCache.js';
import { resetFauveSocket } from '../lib/socket.js';
import { useUploadStore } from './uploadStore.js';

interface AuthState {
  session: SessionInfo | null;
  loading: boolean;
  initialized: boolean;
  fetchMe: () => Promise<void>;
  setSession: (session: SessionInfo) => void;
  login: (username: string, password: string) => Promise<SessionInfo>;
  register: (
    username: string,
    password: string,
    displayName: string,
    email?: string
  ) => Promise<SessionInfo>;
  guestJoin: (code: string, displayName: string) => Promise<{ roomId: string; code: string }>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  session: null,
  loading: false,
  initialized: false,

  fetchMe: async () => {
    set({ loading: true });
    try {
      const { session } = await api.getMe();
      saveOfflineSessionHint(session);
      set({ session, initialized: true, loading: false });
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        clearOfflineSessionHint();
        await clearOfflineCache();
        set({ session: null, initialized: true, loading: false });
        return;
      }
      // Network/offline error: restore last logged-in session hint so user can view their own offline cache
      const hint = loadOfflineSessionHint();
      set({ session: hint, initialized: true, loading: false });
    }
  },

  setSession: (session) => {
    saveOfflineSessionHint(session);
    set({ session, initialized: true });
  },

  login: async (username, password) => {
    const prevOwner = get().session?.memberKey;
    const { session } = await api.login({ username, password });
    if (prevOwner && prevOwner !== session.memberKey) {
      void clearOfflineCache(prevOwner);
    }
    saveOfflineSessionHint(session);
    resetFauveSocket();
    set({ session, initialized: true });
    return session;
  },

  register: async (username, password, displayName, email) => {
    const prevOwner = get().session?.memberKey;
    const { session } = await api.register({ username, password, displayName, email });
    if (prevOwner && prevOwner !== session.memberKey) {
      void clearOfflineCache(prevOwner);
    }
    saveOfflineSessionHint(session);
    resetFauveSocket();
    set({ session, initialized: true });
    return session;
  },

  guestJoin: async (code, displayName) => {
    const prevOwner = get().session?.memberKey;
    const res = await api.guestJoinRoom(code, displayName);
    if (prevOwner && prevOwner !== res.session.memberKey) {
      void clearOfflineCache(prevOwner);
    }
    saveOfflineSessionHint(res.session);
    resetFauveSocket();
    set({ session: res.session, initialized: true });
    return { roomId: res.roomId, code: res.code };
  },

  logout: async () => {
    try {
      await api.logout();
    } finally {
      useUploadStore.getState().clearAll();
      clearOfflineSessionHint();
      await clearOfflineCache();
      resetFauveSocket();
      set({ session: null, initialized: true });
    }
  },
}));
