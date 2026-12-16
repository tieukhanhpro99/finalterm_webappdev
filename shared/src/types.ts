export type Role = 'host' | 'guest';

export interface SessionInfo {
  sessionId: string;
  role: Role;
  displayName: string;
  userId?: string;
  username?: string;
  email?: string | null;
  roomId?: string;
  memberKey: string;
}

export type StageSourceType = 'none' | 'browser' | 'image' | 'mp4' | 'document' | 'screenshare';

export interface PlaybackState {
  stateVersion: number;
  paused: boolean;
  refPositionSec: number;
  appliedAtServerMs: number;
  playbackRate: number;
}

export interface RoomMember {
  memberKey: string;
  displayName: string;
  role: Role;
  canDraw: boolean;
  canControl: boolean;
  online: boolean;
}

export type MediaKind = 'image' | 'mp4' | 'document';
export type MediaStatus = 'uploading' | 'ready' | 'error' | 'cancelled';

export interface MediaAsset {
  id: string;
  roomId: string;
  ownerUserId: string;
  originalName: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  status: MediaStatus;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  pageCount?: number | null;
  createdAt: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export type StrokeTool = 'pen' | 'highlighter' | 'arrow' | 'rect';

export type AnnotationCategory = 'question' | 'feedback' | 'issue' | 'highlight';

export interface AnnotationReply {
  id: string;
  annotationId: string;
  authorKey: string;
  authorName: string;
  message: string;
  createdAt: number;
}

export interface Stroke {
  id: string;
  tool: StrokeTool;
  color: string;
  width: number;
  points: NormalizedPoint[];
  authorKey?: string;
  authorName?: string;
}

export interface SavedAnnotation {
  id: string;
  roomId: string;
  mediaId: string | null;
  authorKey: string;
  authorName: string;
  strokes: Stroke[];
  category: AnnotationCategory;
  message: string;
  timestampSec: number | null;
  previewUrl: string | null;
  resolved: boolean;
  replies: AnnotationReply[];
  createdAt: number;
}

export interface LaserPayload {
  memberKey: string;
  displayName: string;
  x: number;
  y: number;
  color: string;
  ts: number;
}

export interface BrowserProfileInfo {
  id: string;
  ownerUserId: string;
  diskKey: string;
  activeRoomId: string | null;
  lockedAt: number | null;
  createdAt: number;
  profileBytes?: number;
}

export type NekoMode = 'demo' | 'single' | 'docker';

export interface NekoStatus {
  mode: NekoMode;
  active: boolean;
  activeRoomId: string | null;
  profileDiskKey: string | null;
  currentUrl: string;
  port?: number | null;
  message?: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  authorKey: string | null;
  authorName: string;
  type: 'text' | 'system';
  content: string;
  createdAt: number;
}

export interface ReactionPayload {
  id: string;
  emoji: string;
  authorName: string;
  ts: number;
}

export interface CallParticipant {
  memberKey: string;
  displayName: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export interface WebRtcStatsSnapshot {
  fps: number;
  bitrateKbps: number;
  width: number;
  height: number;
  rttMs: number;
  jitterMs: number;
  packetsLost: number;
}

export interface ScreenShareState {
  active: boolean;
  sharerKey: string | null;
  sharerName: string | null;
  hasAudio: boolean;
  preset: 'motion' | 'detail';
}

export interface ViewProposal {
  id: string;
  roomId: string;
  requesterKey: string;
  requesterName: string;
  sourceType: 'image' | 'mp4' | 'document';
  mediaId: string | null;
  mediaName: string | null;
  positionSec: number | null;
  annotationId: string | null;
  note: string | null;
  createdAt: number;
}

export interface ViewProposalResolvedPayload {
  proposalId: string;
  accept: boolean;
  requesterKey: string;
  resolverName: string;
}

export interface RoomSummary {
  id: string;
  code: string;
  name: string;
  hostUserId: string;
  hostName: string;
  currentSourceType: StageSourceType;
  createdAt: number;
}

export interface RoomSnapshot {
  room: RoomSummary;
  currentSourceType: StageSourceType;
  currentMediaId: string | null;
  playback: PlaybackState;
  members: RoomMember[];
  mediaAssets: MediaAsset[];
  liveStrokes: Stroke[];
  annotations: SavedAnnotation[];
  messages: ChatMessage[];
  callParticipants: CallParticipant[];
  screenShare: ScreenShareState;
  viewProposals: ViewProposal[];
  nekoStatus: NekoStatus;
}

export interface QuotaInfo {
  usedBytes: number;
  inFlightBytes: number;
  quotaBytes: number;
  maxImageBytes: number;
  maxMp4Bytes: number;
  maxDocumentBytes: number;
}

export interface ClockSyncResponse {
  serverTimeMs: number;
}

export interface PlaybackCommandPayload {
  roomId: string;
  stateVersion: number;
  command: 'play' | 'pause' | 'seek';
  positionSec: number;
}

export interface PlaybackBroadcastPayload extends PlaybackState {
  immediate: boolean;
}

export interface StageUpdatePayload {
  sourceType: StageSourceType;
  mediaId: string | null;
  playback: PlaybackState;
}

export interface AnnotationJumpPayload {
  roomId: string;
  annotationId: string;
}

export interface MemberPermissionPayload {
  roomId: string;
  memberKey: string;
  canDraw?: boolean;
  canControl?: boolean;
}

export interface SocketAck<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}

export interface ClientToServerEvents {
  'clock:sync': (ack: (res: ClockSyncResponse) => void) => void;
  'room:join': (
    payload: { roomId: string },
    ack?: (res: SocketAck<RoomSnapshot>) => void
  ) => void;
  'room:leave': (payload: { roomId: string }) => void;
  'stage:set-source': (
    payload: { roomId: string; sourceType: StageSourceType; mediaId?: string | null },
    ack?: (res: SocketAck) => void
  ) => void;
  'playback:command': (
    payload: PlaybackCommandPayload,
    ack?: (res: SocketAck) => void
  ) => void;
  'laser:move': (payload: { roomId: string; x: number; y: number; color: string; ts?: number }) => void;
  'laser:end': (payload: { roomId: string }) => void;
  'draw:live-stroke': (
    payload: { roomId: string; stroke: Stroke },
    ack?: (res: SocketAck) => void
  ) => void;
  'draw:undo-live': (
    payload: { roomId: string },
    ack?: (res: SocketAck) => void
  ) => void;
  'draw:clear-live': (
    payload: { roomId: string },
    ack?: (res: SocketAck) => void
  ) => void;
  'annotation:jump': (
    payload: AnnotationJumpPayload,
    ack?: (res: SocketAck) => void
  ) => void;
  'member:permissions': (
    payload: MemberPermissionPayload,
    ack?: (res: SocketAck) => void
  ) => void;
  'neko:navigate': (
    payload: { roomId: string; url: string },
    ack?: (res: SocketAck<{ url: string }>) => void
  ) => void;
  'chat:send': (
    payload: { roomId: string; content: string },
    ack?: (res: SocketAck<ChatMessage>) => void
  ) => void;
  'reaction:send': (payload: { roomId: string; emoji: string }) => void;
  'call:join': (
    payload: { roomId: string; audioEnabled: boolean; videoEnabled: boolean },
    ack?: (res: SocketAck<CallParticipant[]>) => void
  ) => void;
  'call:leave': (payload: { roomId: string }) => void;
  'call:media-state': (payload: {
    roomId: string;
    audioEnabled: boolean;
    videoEnabled: boolean;
  }) => void;
  'call:signal': (payload: {
    roomId: string;
    toMemberKey: string;
    signalType: 'offer' | 'answer' | 'ice';
    data: unknown;
  }) => void;
  'screenshare:start': (
    payload: { roomId: string; hasAudio: boolean; preset: 'motion' | 'detail' },
    ack?: (res: SocketAck) => void
  ) => void;
  'screenshare:stop': (payload: { roomId: string }, ack?: (res: SocketAck) => void) => void;
  'screenshare:request-offer': (payload: { roomId: string }) => void;
  'screenshare:signal': (payload: {
    roomId: string;
    toMemberKey: string;
    signalType: 'offer' | 'answer' | 'ice';
    data: unknown;
  }) => void;
  'stage:propose-view': (
    payload: {
      roomId: string;
      sourceType: 'image' | 'mp4' | 'document';
      mediaId: string | null;
      positionSec: number | null;
      annotationId?: string | null;
      note?: string | null;
    },
    ack?: (res: SocketAck<{ proposal: ViewProposal }>) => void
  ) => void;
  'stage:resolve-proposal': (
    payload: { roomId: string; proposalId: string; accept: boolean },
    ack?: (res: SocketAck) => void
  ) => void;
}

export interface ServerToClientEvents {
  'room:snapshot': (snapshot: RoomSnapshot) => void;
  'room:updated': (payload: { room: RoomSummary }) => void;
  'room:deleted': (payload: { roomId: string }) => void;
  'member:kicked': (payload: { memberKey: string }) => void;
  'stage:updated': (payload: StageUpdatePayload) => void;
  'playback:state': (payload: PlaybackBroadcastPayload) => void;
  'laser:move': (payload: LaserPayload) => void;
  'laser:end': (payload: { memberKey: string }) => void;
  'draw:live-stroke': (stroke: Stroke) => void;
  'draw:stroke-removed': (payload: { strokeId: string }) => void;
  'draw:clear-live': () => void;
  'annotation:created': (annotation: SavedAnnotation) => void;
  'annotation:updated': (annotation: SavedAnnotation) => void;
  'annotation:replied': (payload: { annotationId: string; reply: AnnotationReply }) => void;
  'annotation:deleted': (payload: { annotationId: string }) => void;
  'annotation:focused': (payload: { annotation: SavedAnnotation }) => void;
  'media:added': (asset: MediaAsset) => void;
  'media:deleted': (payload: { mediaId: string }) => void;
  'members:updated': (members: RoomMember[]) => void;
  'neko:status': (status: NekoStatus) => void;
  'chat:message': (message: ChatMessage) => void;
  'reaction:burst': (reaction: ReactionPayload) => void;
  'call:participants': (participants: CallParticipant[]) => void;
  'call:signal': (payload: {
    fromMemberKey: string;
    fromName: string;
    signalType: 'offer' | 'answer' | 'ice';
    data: unknown;
  }) => void;
  'screenshare:status': (state: ScreenShareState) => void;
  'screenshare:viewer-joined': (payload: { viewerKey: string; viewerName: string }) => void;
  'screenshare:signal': (payload: {
    fromMemberKey: string;
    fromName: string;
    signalType: 'offer' | 'answer' | 'ice';
    data: unknown;
  }) => void;
  'stage:proposals-updated': (proposals: ViewProposal[]) => void;
  'stage:proposal-resolved': (payload: ViewProposalResolvedPayload) => void;
}
