import { create } from 'zustand';
import type { MediaAsset, MediaKind } from '@fauve/shared';
import { tStatic } from '../i18n/translations.js';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_MP4_BYTES = 500 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS = 2;
const TUS_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB per resumable chunk
const TUS_THRESHOLD_BYTES = 2 * 1024 * 1024;

export type UploadStatus =
  | 'queued'
  | 'uploading'
  | 'paused'
  | 'ready'
  | 'error'
  | 'cancelled';

export interface UploadQueueItem {
  id: string;
  roomId: string;
  file: File;
  kind: MediaKind;
  name: string;
  sizeBytes: number;
  progress: number;
  status: UploadStatus;
  resumable: boolean;
  tusLocation?: string;
  uploadedOffset: number;
  error?: string;
  localPreviewUrl: string;
  serverAsset?: MediaAsset;
}

const activeXhrs = new Map<string, XMLHttpRequest>();
const pauseRequested = new Set<string>();
const cancelRequested = new Set<string>();

function getTusFingerprintKey(roomId: string, file: File): string {
  return `fauve_tus:${roomId}:${file.name}:${file.size}:${file.lastModified}`;
}

function saveTusPointer(key: string, location: string): void {
  try {
    window.localStorage.setItem(key, location);
  } catch {
    // ignore storage limits
  }
}

function loadTusPointer(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function clearAllTusPointers(): void {
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('fauve_tus:')) toRemove.push(k);
    }
    for (const k of toRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

function clearTusPointer(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
]);

function detectClientFileKind(file: File): MediaKind | null {
  const name = file.name.toLowerCase();
  if (file.type === 'image/jpeg' || file.type === 'image/png' || /\.(jpe?g|png)$/.test(name)) {
    return 'image';
  }
  if (file.type === 'video/mp4' || /\.mp4$/.test(name)) {
    return 'mp4';
  }
  if (DOCUMENT_MIMES.has(file.type) || /\.(pdf|pptx?|docx?|xlsx?)$/.test(name)) {
    return 'document';
  }
  return null;
}

interface UploadStoreState {
  items: UploadQueueItem[];
  enqueueFiles: (roomId: string, files: FileList | File[]) => void;
  pauseUpload: (id: string) => void;
  resumeUpload: (id: string) => void;
  cancelUpload: (id: string) => void;
  retryUpload: (id: string) => void;
  removeItem: (id: string) => void;
  clearAll: () => void;
}

export const useUploadStore = create<UploadStoreState>((set, get) => {
  const processQueue = () => {
    const state = get();
    const runningCount = state.items.filter((i) => i.status === 'uploading').length;
    const availableSlots = MAX_CONCURRENT_UPLOADS - runningCount;
    if (availableSlots <= 0) return;

    // Smallest pending file first
    const queued = state.items
      .filter((i) => i.status === 'queued')
      .sort((a, b) => a.sizeBytes - b.sizeBytes);

    for (const nextItem of queued.slice(0, availableSlots)) {
      const useTus = nextItem.resumable && nextItem.kind !== 'document';
      if (useTus) {
        void startTusUpload(nextItem.id);
      } else {
        startMultipartUpload(nextItem.id);
      }
    }
  };

  const startMultipartUpload = (id: string) => {
    const item = get().items.find((i) => i.id === id);
    if (!item || item.status !== 'queued') return;

    set((s) => ({
      items: s.items.map((i) =>
        i.id === id ? { ...i, status: 'uploading', progress: 0, error: undefined } : i
      ),
    }));

    const xhr = new XMLHttpRequest();
    activeXhrs.set(id, xhr);

    xhr.open('POST', `/api/rooms/${encodeURIComponent(item.roomId)}/media`, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-File-Size', String(item.sizeBytes));

    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
      set((s) => ({
        items: s.items.map((i) => (i.id === id ? { ...i, progress: pct } : i)),
      }));
    };

    xhr.onload = () => {
      activeXhrs.delete(id);
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { asset: MediaAsset };
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id
                ? {
                    ...i,
                    status: 'ready',
                    progress: 100,
                    uploadedOffset: i.sizeBytes,
                    serverAsset: parsed.asset,
                  }
                : i
            ),
          }));
        } catch {
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id
                ? { ...i, status: 'error', error: 'Phản hồi máy chủ không hợp lệ.' }
                : i
            ),
          }));
        }
      } else {
        let msg = `Tải lên thất bại (${xhr.status}).`;
        try {
          const errJson = JSON.parse(xhr.responseText) as { error?: string };
          if (errJson.error) msg = errJson.error;
        } catch {
          // ignore
        }
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id ? { ...i, status: 'error', error: msg } : i
          ),
        }));
      }
      processQueue();
    };

    xhr.onerror = () => {
      activeXhrs.delete(id);
      set((s) => ({
        items: s.items.map((i) =>
          i.id === id
            ? {
                ...i,
                status: 'error',
                error: 'Mất kết nối mạng khi đang tải tệp. Hãy bấm Thử lại.',
              }
            : i
        ),
      }));
      processQueue();
    };

    xhr.onabort = () => {
      activeXhrs.delete(id);
      set((s) => ({
        items: s.items.map((i) =>
          i.id === id ? { ...i, status: 'cancelled', error: tStatic('uploadCancelled') } : i
        ),
      }));
      processQueue();
    };

    const formData = new FormData();
    formData.append('file', item.file);
    xhr.send(formData);
  };

  const patchChunkXhr = (
    id: string,
    location: string,
    offset: number,
    chunk: Blob,
    totalSize: number
  ): Promise<{ ok: boolean; newOffset: number; aborted?: boolean; error?: string }> => {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      activeXhrs.set(id, xhr);

      xhr.open('PATCH', location, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Tus-Resumable', '1.0.0');
      xhr.setRequestHeader('Upload-Offset', String(offset));
      xhr.setRequestHeader('Content-Type', 'application/offset+octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const loadedTotal = offset + ev.loaded;
        const pct = Math.min(99, Math.round((loadedTotal / totalSize) * 100));
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id ? { ...i, progress: pct, uploadedOffset: loadedTotal } : i
          ),
        }));
      };

      xhr.onload = () => {
        activeXhrs.delete(id);
        if (xhr.status === 204 || xhr.status === 200) {
          const nextOffset = Number(
            xhr.getResponseHeader('Upload-Offset') ?? offset + chunk.size
          );
          resolve({ ok: true, newOffset: nextOffset });
          return;
        }
        let msg = `Lỗi tải đoạn (${xhr.status})`;
        try {
          const j = JSON.parse(xhr.responseText) as { error?: string };
          if (j.error) msg = j.error;
        } catch {
          // ignore
        }
        resolve({ ok: false, newOffset: offset, error: msg });
      };

      xhr.onerror = () => {
        activeXhrs.delete(id);
        resolve({
          ok: false,
          newOffset: offset,
          error: 'Mất kết nối mạng — có thể Tiếp tục (Resume) từ phần đã tải.',
        });
      };

      xhr.onabort = () => {
        activeXhrs.delete(id);
        resolve({ ok: false, newOffset: offset, aborted: true });
      };

      xhr.send(chunk);
    });
  };

  const startTusUpload = async (id: string) => {
    const item = get().items.find((i) => i.id === id);
    if (!item || item.status !== 'queued') return;

    pauseRequested.delete(id);
    cancelRequested.delete(id);

    set((s) => ({
      items: s.items.map((i) =>
        i.id === id
          ? { ...i, status: 'uploading', resumable: true, error: undefined }
          : i
      ),
    }));

    const fpKey = getTusFingerprintKey(item.roomId, item.file);
    let location = item.tusLocation || loadTusPointer(fpKey) || undefined;
    let offset = 0;

    // 1. Check existing tus session via HEAD if pointer exists
    if (location) {
      try {
        const headRes = await fetch(location, {
          method: 'HEAD',
          credentials: 'include',
          headers: { 'Tus-Resumable': '1.0.0' },
        });
        if (cancelRequested.has(id)) {
          cancelRequested.delete(id);
          clearTusPointer(fpKey);
          await fetch(location, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'Tus-Resumable': '1.0.0' },
          }).catch(() => {});
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id
                ? {
                    ...i,
                    status: 'cancelled',
                    tusLocation: undefined,
                    uploadedOffset: 0,
                    progress: 0,
                    error: tStatic('uploadCancelled'),
                  }
                : i
            ),
          }));
          processQueue();
          return;
        }
        if (headRes.ok) {
          offset = Number(headRes.headers.get('Upload-Offset') ?? 0);
        } else {
          location = undefined;
          clearTusPointer(fpKey);
        }
      } catch {
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id
              ? { ...i, status: 'error', error: tStatic('uploadResumeFailed') }
              : i
          ),
        }));
        processQueue();
        return;
      }
    }

    // 2. Create new tus upload session via POST if needed
    if (!location) {
      try {
        const metadata = [
          `filename ${encodeBase64Utf8(item.file.name)}`,
          `filetype ${encodeBase64Utf8(item.file.type || 'video/mp4')}`,
        ].join(',');

        const createRes = await fetch(
          `/api/rooms/${encodeURIComponent(item.roomId)}/tus`,
          {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Tus-Resumable': '1.0.0',
              'Upload-Length': String(item.sizeBytes),
              'Upload-Metadata': metadata,
            },
          }
        );

        if (!createRes.ok) {
          let errMsg = `Không thể tạo phiên upload (${createRes.status})`;
          try {
            const j = (await createRes.json()) as { error?: string };
            if (j.error) errMsg = j.error;
          } catch {
            // ignore
          }
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id ? { ...i, status: 'error', error: errMsg } : i
            ),
          }));
          processQueue();
          return;
        }

        const loc = createRes.headers.get('Location');
        if (!loc) throw new Error('Thiếu header Location từ tus');
        location = loc;
        offset = Number(createRes.headers.get('Upload-Offset') ?? 0);
        saveTusPointer(fpKey, location);

        if (cancelRequested.has(id)) {
          cancelRequested.delete(id);
          clearTusPointer(fpKey);
          await fetch(location, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'Tus-Resumable': '1.0.0' },
          }).catch(() => {});
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id ? { ...i, status: 'cancelled', error: tStatic('uploadCancelled') } : i
            ),
          }));
          processQueue();
          return;
        }
      } catch (err: unknown) {
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id
              ? {
                  ...i,
                  status: 'error',
                  error: err instanceof Error ? err.message : 'Lỗi kết nối mạng.',
                }
              : i
          ),
        }));
        processQueue();
        return;
      }
    }

    set((s) => ({
      items: s.items.map((i) =>
        i.id === id
          ? {
              ...i,
              tusLocation: location,
              uploadedOffset: offset,
              progress: Math.round((offset / item.sizeBytes) * 100),
            }
          : i
      ),
    }));

    // 3. Stream chunks sequentially via PATCH
    while (offset < item.sizeBytes) {
      if (pauseRequested.has(id)) {
        pauseRequested.delete(id);
        set((s) => ({
          items: s.items.map((i) => (i.id === id ? { ...i, status: 'paused' } : i)),
        }));
        processQueue();
        return;
      }
      if (cancelRequested.has(id)) {
        cancelRequested.delete(id);
        clearTusPointer(fpKey);
        await fetch(location, {
          method: 'DELETE',
          credentials: 'include',
          headers: { 'Tus-Resumable': '1.0.0' },
        }).catch(() => {});
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id ? { ...i, status: 'cancelled', error: tStatic('uploadCancelled') } : i
          ),
        }));
        processQueue();
        return;
      }

      const end = Math.min(offset + TUS_CHUNK_BYTES, item.sizeBytes);
      const slice = item.file.slice(offset, end);
      const res = await patchChunkXhr(id, location, offset, slice, item.sizeBytes);

      if (res.aborted) {
        if (pauseRequested.has(id)) {
          pauseRequested.delete(id);
          set((s) => ({
            items: s.items.map((i) => (i.id === id ? { ...i, status: 'paused' } : i)),
          }));
        } else {
          cancelRequested.delete(id);
          clearTusPointer(fpKey);
          await fetch(location, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'Tus-Resumable': '1.0.0' },
          }).catch(() => {});
          set((s) => ({
            items: s.items.map((i) =>
              i.id === id
                ? {
                    ...i,
                    status: 'cancelled',
                    tusLocation: undefined,
                    uploadedOffset: 0,
                    progress: 0,
                    error: tStatic('uploadCancelled'),
                  }
                : i
            ),
          }));
        }
        processQueue();
        return;
      }

      if (!res.ok) {
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id ? { ...i, status: 'error', error: res.error } : i
          ),
        }));
        processQueue();
        return;
      }

      if (!Number.isFinite(res.newOffset) || res.newOffset <= offset) {
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id
              ? { ...i, status: 'error', error: tStatic('uploadResumeFailed') }
              : i
          ),
        }));
        processQueue();
        return;
      }

      offset = res.newOffset;
      set((s) => ({
        items: s.items.map((i) =>
          i.id === id
            ? {
                ...i,
                uploadedOffset: offset,
                progress: Math.min(99, Math.round((offset / item.sizeBytes) * 100)),
              }
            : i
        ),
      }));
    }

    clearTusPointer(fpKey);
    set((s) => ({
      items: s.items.map((i) =>
        i.id === id
          ? { ...i, status: 'ready', progress: 100, uploadedOffset: item.sizeBytes }
          : i
      ),
    }));
    processQueue();
  };

  return {
    items: [],

    enqueueFiles: (roomId, fileList) => {
      const incoming = Array.from(fileList);
      const newItems: UploadQueueItem[] = [];

      for (const file of incoming) {
        const id = crypto.randomUUID();
        const kind = detectClientFileKind(file);
        const localPreviewUrl = URL.createObjectURL(file);
        const resumable =
          kind !== 'document' && (kind === 'mp4' || file.size >= TUS_THRESHOLD_BYTES);

        if (!kind) {
          newItems.push({
            id,
            roomId,
            file,
            kind: 'image',
            name: file.name,
            sizeBytes: file.size,
            progress: 0,
            status: 'error',
            resumable: false,
            uploadedOffset: 0,
            error: tStatic('uploadUnsupportedType'),
            localPreviewUrl,
          });
          continue;
        }

        const limit =
          kind === 'image'
            ? MAX_IMAGE_BYTES
            : kind === 'document'
              ? MAX_DOCUMENT_BYTES
              : MAX_MP4_BYTES;
        if (file.size > limit) {
          newItems.push({
            id,
            roomId,
            file,
            kind,
            name: file.name,
            sizeBytes: file.size,
            progress: 0,
            status: 'error',
            resumable,
            uploadedOffset: 0,
            error:
              kind === 'image'
                ? 'Ảnh vượt quá giới hạn 10 MB.'
                : kind === 'document'
                  ? `Tài liệu vượt quá giới hạn ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`
                  : `Video MP4 vượt quá giới hạn ${Math.round(MAX_MP4_BYTES / (1024 * 1024))} MB.`,
            localPreviewUrl,
          });
          continue;
        }

        const fpKey = getTusFingerprintKey(roomId, file);
        const savedLoc = resumable ? loadTusPointer(fpKey) ?? undefined : undefined;

        newItems.push({
          id,
          roomId,
          file,
          kind,
          name: file.name,
          sizeBytes: file.size,
          progress: 0,
          status: 'queued',
          resumable,
          tusLocation: savedLoc,
          uploadedOffset: 0,
          localPreviewUrl,
        });
      }

      set((s) => ({ items: [...newItems, ...s.items] }));
      processQueue();
    },

    pauseUpload: (id) => {
      const item = get().items.find((i) => i.id === id);
      if (!item || !item.resumable) return;
      if (item.status === 'queued') {
        set((s) => ({
          items: s.items.map((i) => (i.id === id ? { ...i, status: 'paused' } : i)),
        }));
        return;
      }
      if (item.status === 'uploading') {
        pauseRequested.add(id);
        activeXhrs.get(id)?.abort();
      }
    },

    resumeUpload: (id) => {
      const target = get().items.find((i) => i.id === id);
      if (!target) return;
      set((s) => ({
        items: s.items.map((i) =>
          i.id === id ? { ...i, status: 'queued', error: undefined } : i
        ),
      }));
      processQueue();
    },

    cancelUpload: (id) => {
      const item = get().items.find((i) => i.id === id);
      const xhr = activeXhrs.get(id);
      if (item?.status === 'uploading') {
        cancelRequested.add(id);
      }
      if (xhr) {
        xhr.abort();
      } else if (item?.status !== 'uploading') {
        if (item?.tusLocation) {
          clearTusPointer(getTusFingerprintKey(item.roomId, item.file));
          void fetch(item.tusLocation, {
            method: 'DELETE',
            credentials: 'include',
            headers: { 'Tus-Resumable': '1.0.0' },
          }).catch(() => {});
        }
        set((s) => ({
          items: s.items.map((i) =>
            i.id === id
              ? {
                  ...i,
                  status: 'cancelled',
                  tusLocation: undefined,
                  uploadedOffset: 0,
                  progress: 0,
                  error: tStatic('uploadCancelled'),
                }
              : i
          ),
        }));
      }
    },

    retryUpload: (id) => {
      const target = get().items.find((i) => i.id === id);
      if (!target) return;
      const kind = detectClientFileKind(target.file);
      if (!kind) return;
      const limit =
        kind === 'image'
          ? MAX_IMAGE_BYTES
          : kind === 'document'
            ? MAX_DOCUMENT_BYTES
            : MAX_MP4_BYTES;
      if (target.file.size > limit) return;

      set((s) => ({
        items: s.items.map((i) =>
          i.id === id ? { ...i, status: 'queued', error: undefined } : i
        ),
      }));
      processQueue();
    },

    removeItem: (id) => {
      const target = get().items.find((i) => i.id === id);
      if (target?.status === 'uploading') {
        cancelRequested.add(id);
      }
      const xhr = activeXhrs.get(id);
      if (xhr) {
        xhr.abort();
      }
      if (target) {
        URL.revokeObjectURL(target.localPreviewUrl);
      }
      set((s) => ({ items: s.items.filter((i) => i.id !== id) }));
    },

    clearAll: () => {
      for (const item of get().items) {
        if (item.status === 'uploading') {
          cancelRequested.add(item.id);
        }
        const xhr = activeXhrs.get(item.id);
        if (xhr) xhr.abort();
        URL.revokeObjectURL(item.localPreviewUrl);
      }
      clearAllTusPointers();
      set({ items: [] });
    },
  };
});
