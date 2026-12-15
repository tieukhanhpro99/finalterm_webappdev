import type {
  AnnotationCategory,
  AnnotationReply,
  BrowserProfileInfo,
  QuotaInfo,
  RoomSnapshot,
  RoomSummary,
  SavedAnnotation,
  SessionInfo,
  Stroke,
} from '@fauve/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const hasJsonBody = init?.body !== undefined && !(init.body instanceof FormData);
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const contentType = res.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    throw new ApiError(payload?.error || `Lỗi máy chủ (${res.status})`, res.status);
  }
  return payload as T;
}

export const api = {
  getMe: () => apiRequest<{ session: SessionInfo }>('/api/auth/me'),

  register: (body: { username: string; password: string; displayName: string; email?: string }) =>
    apiRequest<{ session: SessionInfo }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  login: (body: { username: string; password: string }) =>
    apiRequest<{ session: SessionInfo }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  logout: () =>
    apiRequest<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  updateAccount: (body: { displayName?: string; email?: string | null }) =>
    apiRequest<{ session: SessionInfo }>('/api/auth/account', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    apiRequest<{ ok: boolean; revokedOtherSessions: number }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  logoutAllOtherDevices: () =>
    apiRequest<{ ok: boolean; revokedOtherSessions: number }>('/api/auth/logout-all', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getProfile: () => apiRequest<{ profile: BrowserProfileInfo }>('/api/profile'),

  resetProfile: () =>
    apiRequest<{ ok: boolean; diskKey: string; profileBytes: number }>('/api/profile/reset', {
      method: 'DELETE',
    }),

  getRooms: () => apiRequest<{ rooms: RoomSummary[] }>('/api/rooms'),

  createRoom: (name: string) =>
    apiRequest<{ room: RoomSummary; snapshot: RoomSnapshot }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  renameRoom: (roomId: string, name: string) =>
    apiRequest<{ room: RoomSummary }>(`/api/rooms/${roomId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  regenerateRoomCode: (roomId: string) =>
    apiRequest<{ room: RoomSummary }>(`/api/rooms/${roomId}/regenerate-code`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  deleteRoom: (roomId: string) =>
    apiRequest<{ ok: boolean }>(`/api/rooms/${roomId}`, {
      method: 'DELETE',
    }),

  kickMember: (roomId: string, memberKey: string) =>
    apiRequest<{ ok: boolean }>(`/api/rooms/${roomId}/members/${encodeURIComponent(memberKey)}`, {
      method: 'DELETE',
    }),

  getRoomByCode: (code: string) =>
    apiRequest<{ room: RoomSummary; snapshot?: RoomSnapshot; requiresJoin: boolean }>(
      `/api/rooms/${encodeURIComponent(code)}`
    ),

  guestJoinRoom: (code: string, displayName: string) =>
    apiRequest<{ session: SessionInfo; roomId: string; code: string }>(
      `/api/rooms/${encodeURIComponent(code)}/guest-join`,
      {
        method: 'POST',
        body: JSON.stringify({ displayName }),
      }
    ),

  getQuota: (roomId: string) =>
    apiRequest<{ quota: QuotaInfo }>(`/api/rooms/${roomId}/quota`),

  deleteMedia: (roomId: string, mediaId: string) =>
    apiRequest<{ ok: boolean }>(`/api/rooms/${roomId}/media/${mediaId}`, {
      method: 'DELETE',
    }),

  createAnnotation: (
    roomId: string,
    body: {
      mediaId: string | null;
      strokes: Stroke[];
      category?: AnnotationCategory;
      message: string;
      timestampSec: number | null;
      previewDataUrl: string | null;
    }
  ) =>
    apiRequest<{ annotation: SavedAnnotation }>(`/api/rooms/${roomId}/annotations`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateAnnotation: (
    roomId: string,
    annotationId: string,
    body: { resolved?: boolean; category?: AnnotationCategory; message?: string }
  ) =>
    apiRequest<{ annotation: SavedAnnotation }>(
      `/api/rooms/${roomId}/annotations/${annotationId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      }
    ),

  replyAnnotation: (roomId: string, annotationId: string, message: string) =>
    apiRequest<{ reply: AnnotationReply }>(
      `/api/rooms/${roomId}/annotations/${annotationId}/replies`,
      {
        method: 'POST',
        body: JSON.stringify({ message }),
      }
    ),

  deleteAnnotation: (roomId: string, annotationId: string) =>
    apiRequest<{ ok: boolean }>(`/api/rooms/${roomId}/annotations/${annotationId}`, {
      method: 'DELETE',
    }),

  getNekoSession: (roomId: string) =>
    apiRequest<{
      mode: 'demo' | 'single' | 'docker';
      active: boolean;
      canControl: boolean;
      wsPath?: string;
      status: RoomSnapshot['nekoStatus'];
    }>(`/api/rooms/${roomId}/neko/session`),

  stopNekoSession: (roomId: string) =>
    apiRequest<{ status: RoomSnapshot['nekoStatus'] }>(`/api/rooms/${roomId}/neko/stop`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  resetRoomNekoProfile: (roomId: string) =>
    apiRequest<{ ok: boolean; diskKey: string }>(`/api/rooms/${roomId}/neko/profile`, {
      method: 'DELETE',
    }),

  getIceServers: () => apiRequest<{ iceServers: RTCIceServer[] }>('/api/rtc/ice-servers'),
};
