import type { DatabaseSync } from 'node:sqlite';
import type {
  AnnotationCategory,
  AnnotationReply,
  CallParticipant,
  ChatMessage,
  MediaAsset,
  NekoStatus,
  PlaybackState,
  RoomMember,
  RoomSnapshot,
  RoomSummary,
  SavedAnnotation,
  ScreenShareState,
  StageSourceType,
  Stroke,
  ViewProposal,
} from '@fauve/shared';
import type { ServerConfig } from '../../config.js';

const DEFAULT_SCREENSHARE_STATE: ScreenShareState = {
  active: false,
  sharerKey: null,
  sharerName: null,
  hasAudio: false,
  preset: 'motion',
};

export interface ActiveNekoRoomEntry {
  roomId: string;
  profileKey: string;
  internalUrl: string;
  port: number | null;
  currentUrl: string;
  lastActiveAt: number;
}

export interface RegisteredNekoSocket {
  roomId: string;
  memberKey: string;
  sessionId: string;
  userId?: string;
  close: () => void;
}

export class RoomRuntimeCoordinator {
  private onlineMembers = new Map<string, Map<string, number>>();
  private liveStrokesByRoom = new Map<string, Stroke[]>();
  private nekoSessionsByRoom = new Map<string, ActiveNekoRoomEntry>();
  private callParticipantsByRoom = new Map<string, Map<string, CallParticipant>>();
  private callSocketsByRoom = new Map<string, Map<string, string>>();
  private screenShareByRoom = new Map<string, ScreenShareState>();
  private screenShareSocketByRoom = new Map<string, string>();
  private viewProposalsByRoom = new Map<string, ViewProposal[]>();
  private roomEmptySince = new Map<string, number>();
  private nekoSockets = new Set<RegisteredNekoSocket>();

  markOnline(roomId: string, memberKey: string): void {
    let counts = this.onlineMembers.get(roomId);
    if (!counts) {
      counts = new Map();
      this.onlineMembers.set(roomId, counts);
    }
    counts.set(memberKey, (counts.get(memberKey) ?? 0) + 1);
    this.roomEmptySince.delete(roomId);
  }

  markOffline(roomId: string, memberKey: string): void {
    const counts = this.onlineMembers.get(roomId);
    if (!counts) return;
    const next = (counts.get(memberKey) ?? 0) - 1;
    if (next <= 0) {
      counts.delete(memberKey);
    } else {
      counts.set(memberKey, next);
    }
    if (counts.size === 0) {
      this.roomEmptySince.set(roomId, Date.now());
    }
  }

  isOnline(roomId: string, memberKey: string): boolean {
    return (this.onlineMembers.get(roomId)?.get(memberKey) ?? 0) > 0;
  }

  getOnlineCount(roomId: string): number {
    return this.onlineMembers.get(roomId)?.size ?? 0;
  }

  getIdleNekoRoomIds(idleTimeoutMs: number): string[] {
    const now = Date.now();
    const expired: string[] = [];
    for (const [roomId, entry] of this.nekoSessionsByRoom.entries()) {
      if (this.getOnlineCount(roomId) > 0) continue;
      const emptySince = this.roomEmptySince.get(roomId) ?? entry.lastActiveAt;
      if (now - emptySince >= idleTimeoutMs) {
        expired.push(roomId);
      }
    }
    return expired;
  }

  getLiveStrokes(roomId: string): Stroke[] {
    return this.liveStrokesByRoom.get(roomId) ?? [];
  }

  addLiveStroke(roomId: string, stroke: Stroke): void {
    const list = this.liveStrokesByRoom.get(roomId) ?? [];
    list.push(stroke);
    if (list.length > 500) {
      list.shift();
    }
    this.liveStrokesByRoom.set(roomId, list);
  }

  popLastOwnLiveStroke(roomId: string, memberKey: string): string | null {
    const list = this.liveStrokesByRoom.get(roomId);
    if (!list || list.length === 0) return null;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].authorKey === memberKey) {
        const [removed] = list.splice(i, 1);
        return removed.id;
      }
    }
    return null;
  }

  clearLiveStrokes(roomId: string): void {
    this.liveStrokesByRoom.set(roomId, []);
  }

  // Neko multi-room + single-mode compatible tracking
  getNekoEntry(roomId: string): ActiveNekoRoomEntry | null {
    return this.nekoSessionsByRoom.get(roomId) ?? null;
  }

  getAnyActiveNekoEntry(): ActiveNekoRoomEntry | null {
    const first = this.nekoSessionsByRoom.values().next();
    return first.done ? null : first.value;
  }

  setNekoEntry(entry: ActiveNekoRoomEntry): void {
    this.nekoSessionsByRoom.set(entry.roomId, entry);
  }

  removeNekoEntry(roomId: string): void {
    this.nekoSessionsByRoom.delete(roomId);
  }

  setNekoUrl(roomId: string, url: string): void {
    const existing = this.nekoSessionsByRoom.get(roomId);
    if (existing) {
      existing.currentUrl = url;
      existing.lastActiveAt = Date.now();
    }
  }

  // Call Mesh Participants
  getCallParticipants(roomId: string): CallParticipant[] {
    const map = this.callParticipantsByRoom.get(roomId);
    return map ? Array.from(map.values()) : [];
  }

  joinCall(roomId: string, participant: CallParticipant, socketId?: string): CallParticipant[] {
    let map = this.callParticipantsByRoom.get(roomId);
    if (!map) {
      map = new Map();
      this.callParticipantsByRoom.set(roomId, map);
    }
    map.set(participant.memberKey, participant);
    if (socketId) {
      let sockMap = this.callSocketsByRoom.get(roomId);
      if (!sockMap) {
        sockMap = new Map();
        this.callSocketsByRoom.set(roomId, sockMap);
      }
      sockMap.set(participant.memberKey, socketId);
    }
    return Array.from(map.values());
  }

  updateCallMediaState(
    roomId: string,
    memberKey: string,
    audioEnabled: boolean,
    videoEnabled: boolean
  ): CallParticipant[] {
    const map = this.callParticipantsByRoom.get(roomId);
    const existing = map?.get(memberKey);
    if (existing && map) {
      map.set(memberKey, { ...existing, audioEnabled, videoEnabled });
    }
    return this.getCallParticipants(roomId);
  }

  leaveCall(roomId: string, memberKey: string): CallParticipant[] {
    const map = this.callParticipantsByRoom.get(roomId);
    this.callSocketsByRoom.get(roomId)?.delete(memberKey);
    if (!map) return [];
    map.delete(memberKey);
    if (map.size === 0) {
      this.callParticipantsByRoom.delete(roomId);
      this.callSocketsByRoom.delete(roomId);
      return [];
    }
    return Array.from(map.values());
  }

  leaveCallBySocket(roomId: string, memberKey: string, socketId: string): CallParticipant[] | null {
    if (!this.callParticipantsByRoom.get(roomId)?.has(memberKey)) {
      return null;
    }
    const sockMap = this.callSocketsByRoom.get(roomId);
    const ownerSocket = sockMap?.get(memberKey);
    if (ownerSocket && ownerSocket !== socketId) {
      return null;
    }
    return this.leaveCall(roomId, memberKey);
  }

  // Low-Latency WebRTC Screen Share
  getScreenShare(roomId: string): ScreenShareState {
    return this.screenShareByRoom.get(roomId) ?? { ...DEFAULT_SCREENSHARE_STATE };
  }

  setScreenShare(roomId: string, state: ScreenShareState, socketId?: string): void {
    this.screenShareByRoom.set(roomId, state);
    if (socketId) {
      this.screenShareSocketByRoom.set(roomId, socketId);
    } else {
      this.screenShareSocketByRoom.delete(roomId);
    }
  }

  clearScreenShare(roomId: string): ScreenShareState {
    this.screenShareByRoom.delete(roomId);
    this.screenShareSocketByRoom.delete(roomId);
    return { ...DEFAULT_SCREENSHARE_STATE };
  }

  isScreenShareOwnedBySocket(roomId: string, memberKey: string, socketId: string): boolean {
    const cur = this.screenShareByRoom.get(roomId);
    if (!cur || !cur.active || cur.sharerKey !== memberKey) return false;
    const ownerSocket = this.screenShareSocketByRoom.get(roomId);
    if (ownerSocket) return ownerSocket === socketId;
    return !this.isOnline(roomId, memberKey);
  }

  registerNekoSocket(entry: RegisteredNekoSocket): void {
    this.nekoSockets.add(entry);
  }

  unregisterNekoSocket(entry: RegisteredNekoSocket): void {
    this.nekoSockets.delete(entry);
  }

  closeNekoSocketsBySession(sessionId: string): void {
    for (const entry of Array.from(this.nekoSockets)) {
      if (entry.sessionId === sessionId) {
        entry.close();
      }
    }
  }

  closeNekoSocketsByUser(userId: string, exceptSessionId?: string): void {
    for (const entry of Array.from(this.nekoSockets)) {
      if (entry.userId === userId && entry.sessionId !== exceptSessionId) {
        entry.close();
      }
    }
  }

  closeNekoSocketsByRoomMember(roomId: string, memberKey: string): void {
    for (const entry of Array.from(this.nekoSockets)) {
      if (entry.roomId === roomId && entry.memberKey === memberKey) {
        entry.close();
      }
    }
  }

  closeNekoSocketsByRoom(roomId: string): void {
    for (const entry of Array.from(this.nekoSockets)) {
      if (entry.roomId === roomId) {
        entry.close();
      }
    }
  }

  // Viewer "Invite to View This Page/Moment" Proposals (TTL 3 minutes, max 1 pending per requester)
  getViewProposals(roomId: string): ViewProposal[] {
    const cutoff = Date.now() - 3 * 60 * 1000;
    const list = (this.viewProposalsByRoom.get(roomId) ?? []).filter(
      (p) => p.createdAt >= cutoff
    );
    if (list.length === 0) {
      this.viewProposalsByRoom.delete(roomId);
    } else {
      this.viewProposalsByRoom.set(roomId, list);
    }
    return list;
  }

  upsertViewProposal(roomId: string, proposal: ViewProposal): ViewProposal[] {
    const existing = this.getViewProposals(roomId).filter(
      (p) => p.requesterKey !== proposal.requesterKey
    );
    const next = [proposal, ...existing].slice(0, 10);
    this.viewProposalsByRoom.set(roomId, next);
    return next;
  }

  takeViewProposal(
    roomId: string,
    proposalId: string
  ): { proposal: ViewProposal | null; remaining: ViewProposal[] } {
    const current = this.getViewProposals(roomId);
    const found = current.find((p) => p.id === proposalId) ?? null;
    const remaining = current.filter((p) => p.id !== proposalId);
    if (remaining.length === 0) {
      this.viewProposalsByRoom.delete(roomId);
    } else {
      this.viewProposalsByRoom.set(roomId, remaining);
    }
    return { proposal: found, remaining };
  }

  clearRoomRuntime(roomId: string): void {
    this.onlineMembers.delete(roomId);
    this.liveStrokesByRoom.delete(roomId);
    this.nekoSessionsByRoom.delete(roomId);
    this.callParticipantsByRoom.delete(roomId);
    this.callSocketsByRoom.delete(roomId);
    this.screenShareByRoom.delete(roomId);
    this.screenShareSocketByRoom.delete(roomId);
    this.viewProposalsByRoom.delete(roomId);
    this.roomEmptySince.delete(roomId);
    for (const entry of Array.from(this.nekoSockets)) {
      if (entry.roomId === roomId) {
        entry.close();
      }
    }
  }
}

export function getRoomMembers(
  db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  roomId: string
): RoomMember[] {
  const rows = db
    .prepare(
      `SELECT member_key, display_name, role, can_draw, can_control
       FROM room_members WHERE room_id = ? ORDER BY role DESC, joined_at ASC`
    )
    .all(roomId) as Array<{
    member_key: string;
    display_name: string;
    role: 'host' | 'guest';
    can_draw: number;
    can_control: number;
  }>;

  return rows.map((r) => ({
    memberKey: r.member_key,
    displayName: r.display_name,
    role: r.role,
    canDraw: r.can_draw === 1,
    canControl: r.can_control === 1,
    online: coordinator.isOnline(roomId, r.member_key),
  }));
}

export function getRoomMediaAssets(db: DatabaseSync, roomId: string): MediaAsset[] {
  const rows = db
    .prepare(
      `SELECT id, room_id, owner_user_id, original_name, kind, mime_type, size_bytes, status, width, height, duration_sec, page_count, created_at
       FROM media_assets WHERE room_id = ? ORDER BY created_at DESC`
    )
    .all(roomId) as Array<{
    id: string;
    room_id: string;
    owner_user_id: string;
    original_name: string;
    kind: MediaAsset['kind'];
    mime_type: string;
    size_bytes: number;
    status: 'uploading' | 'ready' | 'error' | 'cancelled';
    width: number | null;
    height: number | null;
    duration_sec: number | null;
    page_count: number | null;
    created_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    ownerUserId: r.owner_user_id,
    originalName: r.original_name,
    kind: r.kind,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    status: r.status,
    width: r.width,
    height: r.height,
    durationSec: r.duration_sec,
    pageCount: r.page_count,
    createdAt: r.created_at,
  }));
}

const VALID_CATEGORIES = new Set<AnnotationCategory>([
  'question',
  'feedback',
  'issue',
  'highlight',
]);

interface RawAnnotationRow {
  id: string;
  room_id: string;
  media_id: string | null;
  author_key: string;
  author_name: string;
  strokes_json: string;
  category: string | null;
  message: string;
  timestamp_sec: number | null;
  preview_key: string | null;
  resolved: number | null;
  created_at: number;
}

function hydrateAnnotationRows(db: DatabaseSync, rows: RawAnnotationRow[]): SavedAnnotation[] {
  if (rows.length === 0) return [];
  const annIds = rows.map((r) => r.id);
  const placeholders = annIds.map(() => '?').join(', ');
  const replyRows = db
    .prepare(
      `SELECT id, annotation_id, author_key, author_name, message, created_at
       FROM annotation_replies
       WHERE annotation_id IN (${placeholders})
       ORDER BY created_at ASC`
    )
    .all(...annIds) as Array<{
    id: string;
    annotation_id: string;
    author_key: string;
    author_name: string;
    message: string;
    created_at: number;
  }>;

  const repliesByAnn = new Map<string, AnnotationReply[]>();
  for (const rep of replyRows) {
    const list = repliesByAnn.get(rep.annotation_id) ?? [];
    list.push({
      id: rep.id,
      annotationId: rep.annotation_id,
      authorKey: rep.author_key,
      authorName: rep.author_name,
      message: rep.message,
      createdAt: rep.created_at,
    });
    repliesByAnn.set(rep.annotation_id, list);
  }

  return rows.map((r) => {
    const rawCat = r.category as AnnotationCategory;
    const category: AnnotationCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : 'feedback';
    return {
      id: r.id,
      roomId: r.room_id,
      mediaId: r.media_id,
      authorKey: r.author_key,
      authorName: r.author_name,
      strokes: JSON.parse(r.strokes_json) as Stroke[],
      category,
      message: r.message,
      timestampSec: r.timestamp_sec,
      previewUrl: r.preview_key ? `/api/annotations/${r.id}/preview` : null,
      resolved: r.resolved === 1,
      replies: repliesByAnn.get(r.id) ?? [],
      createdAt: r.created_at,
    };
  });
}

export function getRoomAnnotations(db: DatabaseSync, roomId: string): SavedAnnotation[] {
  const rows = db
    .prepare(
      `SELECT id, room_id, media_id, author_key, author_name, strokes_json, category, message, timestamp_sec, preview_key, resolved, created_at
       FROM annotations WHERE room_id = ? ORDER BY created_at DESC`
    )
    .all(roomId) as unknown as RawAnnotationRow[];

  return hydrateAnnotationRows(db, rows);
}

export function getAnnotationById(
  db: DatabaseSync,
  roomId: string,
  annotationId: string
): SavedAnnotation | null {
  const row = db
    .prepare(
      `SELECT id, room_id, media_id, author_key, author_name, strokes_json, category, message, timestamp_sec, preview_key, resolved, created_at
       FROM annotations WHERE id = ? AND room_id = ?`
    )
    .get(annotationId, roomId) as unknown as RawAnnotationRow | undefined;

  if (!row) return null;
  return hydrateAnnotationRows(db, [row])[0] ?? null;
}

export function getRoomMessages(db: DatabaseSync, roomId: string): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT id, room_id, author_key, author_name, type, content, created_at
       FROM (
         SELECT id, room_id, author_key, author_name, type, content, created_at
         FROM chat_messages
         WHERE room_id = ?
         ORDER BY created_at DESC
         LIMIT 100
       )
       ORDER BY created_at ASC`
    )
    .all(roomId) as Array<{
    id: string;
    room_id: string;
    author_key: string | null;
    author_name: string;
    type: 'text' | 'system';
    content: string;
    created_at: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    authorKey: r.author_key,
    authorName: r.author_name,
    type: r.type,
    content: r.content,
    createdAt: r.created_at,
  }));
}

export function getNekoStatus(
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig,
  roomId: string
): NekoStatus {
  const entry = coordinator.getNekoEntry(roomId);
  if (entry) {
    return {
      mode: config.nekoMode,
      active: true,
      activeRoomId: entry.roomId,
      profileDiskKey: entry.profileKey,
      currentUrl: entry.currentUrl,
      port: entry.port,
    };
  }
  return {
    mode: config.nekoMode,
    active: false,
    activeRoomId: null,
    profileDiskKey: null,
    currentUrl: 'https://www.youtube.com',
    port: null,
  };
}

export function buildRoomSnapshot(
  db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig,
  roomId: string
): RoomSnapshot | null {
  const row = db
    .prepare(
      `SELECT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name,
              r.current_source_type, r.current_media_id, r.state_version,
              r.playback_paused, r.playback_ref_pos, r.playback_applied_at, r.created_at
       FROM rooms r
       JOIN users u ON u.id = r.host_user_id
       WHERE r.id = ?`
    )
    .get(roomId) as
    | {
        id: string;
        code: string;
        name: string;
        host_user_id: string;
        host_name: string;
        current_source_type: StageSourceType;
        current_media_id: string | null;
        state_version: number;
        playback_paused: number;
        playback_ref_pos: number;
        playback_applied_at: number;
        created_at: number;
      }
    | undefined;

  if (!row) return null;

  const room: RoomSummary = {
    id: row.id,
    code: row.code,
    name: row.name,
    hostUserId: row.host_user_id,
    hostName: row.host_name,
    currentSourceType: row.current_source_type,
    createdAt: row.created_at,
  };

  const playback: PlaybackState = {
    stateVersion: row.state_version,
    paused: row.playback_paused === 1,
    refPositionSec: row.playback_ref_pos,
    appliedAtServerMs: row.playback_applied_at,
    playbackRate: 1,
  };

  return {
    room,
    currentSourceType: row.current_source_type,
    currentMediaId: row.current_media_id,
    playback,
    members: getRoomMembers(db, coordinator, roomId),
    mediaAssets: getRoomMediaAssets(db, roomId),
    liveStrokes: coordinator.getLiveStrokes(roomId),
    annotations: getRoomAnnotations(db, roomId),
    messages: getRoomMessages(db, roomId),
    callParticipants: coordinator.getCallParticipants(roomId),
    screenShare: coordinator.getScreenShare(roomId),
    viewProposals: coordinator.getViewProposals(roomId),
    nekoStatus: getNekoStatus(coordinator, config, roomId),
  };
}
