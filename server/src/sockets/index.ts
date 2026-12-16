import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type http from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type {
  ChatMessage,
  ClientToServerEvents,
  PlaybackBroadcastPayload,
  PlaybackState,
  ServerToClientEvents,
  SessionInfo,
  StageSourceType,
  Stroke,
  ViewProposal,
} from '@fauve/shared';
import type { ServerConfig } from '../config.js';
import {
  getMemberPermissions,
  hasRoomAccess,
} from '../modules/auth/guards.js';
import {
  getSessionByRawToken,
  isSessionActive,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
} from '../modules/auth/session.js';
import {
  buildRoomSnapshot,
  getAnnotationById,
  getNekoStatus,
  getRoomMembers,
  RoomRuntimeCoordinator,
} from '../modules/rooms/roomState.js';
import { validateExternalBrowserUrl } from '../utils/ssrfGuard.js';
import { isAllowedWsOrigin } from '../utils/wsOrigin.js';

type TypedSocket = Socket<ClientToServerEvents, ServerToClientEvents>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function disconnectSessionSockets(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>,
  sessionId: string
): void {
  for (const sock of io.sockets.sockets.values()) {
    const sess = sock.data.session as SessionInfo | undefined;
    if (sess?.sessionId === sessionId) {
      sock.disconnect(true);
    }
  }
}

export function disconnectUserSockets(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>,
  userId: string,
  exceptSessionId?: string
): void {
  for (const sock of io.sockets.sockets.values()) {
    const sess = sock.data.session as SessionInfo | undefined;
    if (sess?.userId === userId && sess.sessionId !== exceptSessionId) {
      sock.disconnect(true);
    }
  }
}

export function kickMemberSocketsFromRoom(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>,
  coordinator: RoomRuntimeCoordinator,
  roomId: string,
  memberKey: string
): void {
  for (const sock of io.sockets.sockets.values()) {
    const sess = sock.data.session as SessionInfo | undefined;
    const leaveFn = sock.data.leaveRoomCleanup as ((id: string) => void) | undefined;
    if (sess?.memberKey === memberKey) {
      if (leaveFn) {
        leaveFn(roomId);
      } else {
        void sock.leave(roomId);
      }
      if (sess.role === 'guest' && sess.roomId === roomId) {
        sock.disconnect(true);
      }
    }
  }
  const curShare = coordinator.getScreenShare(roomId);
  if (curShare.active && curShare.sharerKey === memberKey) {
    io.to(roomId).emit('screenshare:status', coordinator.clearScreenShare(roomId));
  }
}

export function updateUserDisplayNameOnSockets(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>,
  db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  userId: string,
  displayName: string
): void {
  const affectedRooms = new Set<string>();
  for (const sock of io.sockets.sockets.values()) {
    const sess = sock.data.session as SessionInfo | undefined;
    if (sess?.userId === userId) {
      sess.displayName = displayName;
      const joined = sock.data.joinedRooms as Set<string> | undefined;
      if (joined) {
        for (const rId of joined) affectedRooms.add(rId);
      }
    }
  }
  for (const roomId of affectedRooms) {
    io.to(roomId).emit('members:updated', getRoomMembers(db, coordinator, roomId));
  }
}

export function stopMemberScreenShareIfActive(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null,
  db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  roomId: string,
  memberKey: string
): void {
  const cur = coordinator.getScreenShare(roomId);
  if (!cur.active || cur.sharerKey !== memberKey) return;

  const cleared = coordinator.clearScreenShare(roomId);
  io?.to(roomId).emit('screenshare:status', cleared);

  const roomRow = db
    .prepare(`SELECT current_source_type FROM rooms WHERE id = ?`)
    .get(roomId) as { current_source_type: string } | undefined;
  if (roomRow?.current_source_type === 'screenshare') {
    const now = Date.now();
    db.prepare(
      `UPDATE rooms
       SET current_source_type = 'none', current_media_id = NULL, state_version = state_version + 1,
           playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ?
       WHERE id = ?`
    ).run(now, roomId);
    const updated = db
      .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
      .get(roomId) as { state_version: number } | undefined;
    io?.to(roomId).emit('stage:updated', {
      sourceType: 'none',
      mediaId: null,
      playback: {
        stateVersion: updated?.state_version ?? 1,
        paused: true,
        refPositionSec: 0,
        appliedAtServerMs: now,
        playbackRate: 1,
      },
    });
  }
}

export function cleanupDeletedRoomSockets(
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null,
  roomId: string
): void {
  if (!io) return;
  for (const sock of io.sockets.sockets.values()) {
    const sockSession = sock.data.session as SessionInfo | undefined;
    const joined = sock.data.joinedRooms as Set<string> | undefined;
    if (joined?.has(roomId)) {
      joined.delete(roomId);
      void sock.leave(roomId);
    }
    if (sockSession?.role === 'guest' && sockSession.roomId === roomId) {
      sock.disconnect(true);
    }
  }
}

export function attachSocketIO(
  httpServer: http.Server,
  db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig
): SocketIOServer<ClientToServerEvents, ServerToClientEvents> {
  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    destroyUpgrade: false,
    allowRequest: (req, callback) => {
      if (isAllowedWsOrigin(req.headers.origin, req.headers.host, config.publicOrigin)) {
        callback(null, true);
      } else {
        callback('Origin not allowed', false);
      }
    },
  });

  const applyRoomStageJump = (
    roomId: string,
    targetSource: StageSourceType,
    mediaId: string | null,
    targetPos: number
  ) => {
    if (coordinator.getScreenShare(roomId).active) {
      io.to(roomId).emit('screenshare:status', coordinator.clearScreenShare(roomId));
    }

    const now = Date.now();
    db.prepare(
      `UPDATE rooms
       SET current_source_type = ?, current_media_id = ?, state_version = state_version + 1,
           playback_paused = 1, playback_ref_pos = ?, playback_applied_at = ?
       WHERE id = ?`
    ).run(targetSource, mediaId, targetPos, now, roomId);

    const updated = db
      .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
      .get(roomId) as { state_version: number };

    coordinator.clearLiveStrokes(roomId);

    const playback: PlaybackState = {
      stateVersion: updated.state_version,
      paused: true,
      refPositionSec: targetPos,
      appliedAtServerMs: now,
      playbackRate: 1,
    };

    io.to(roomId).emit('stage:updated', {
      sourceType: targetSource,
      mediaId,
      playback,
    });
    io.to(roomId).emit('draw:clear-live');
    io.to(roomId).emit('playback:state', { ...playback, immediate: true });
  };

  io.use((socket, next) => {
    const rawToken = parseCookieHeader(
      socket.handshake.headers.cookie,
      SESSION_COOKIE_NAME
    );
    const session = getSessionByRawToken(db, rawToken);
    if (!session) {
      return next(new Error('Unauthorized'));
    }
    socket.data.session = session;
    socket.data.joinedRooms = new Set<string>();
    next();
  });

  io.on('connection', (socket: TypedSocket) => {
    const session = socket.data.session as SessionInfo;
    const joinedRooms = socket.data.joinedRooms as Set<string>;

    const ensureActiveSession = (): boolean => {
      if (!isSessionActive(db, session.sessionId)) {
        socket.disconnect(true);
        return false;
      }
      return true;
    };

    const leaveRoomCleanup = (roomId: string) => {
      if (!joinedRooms.has(roomId)) return;
      joinedRooms.delete(roomId);
      void socket.leave(roomId);
      coordinator.markOffline(roomId, session.memberKey);

      const remainingCall = coordinator.leaveCallBySocket(roomId, session.memberKey, socket.id);
      if (remainingCall !== null) {
        io.to(roomId).emit('call:participants', remainingCall);
      }

      if (coordinator.isScreenShareOwnedBySocket(roomId, session.memberKey, socket.id)) {
        io.to(roomId).emit('screenshare:status', coordinator.clearScreenShare(roomId));
        const roomRow = db
          .prepare(`SELECT current_source_type FROM rooms WHERE id = ?`)
          .get(roomId) as { current_source_type: string } | undefined;
        if (roomRow?.current_source_type === 'screenshare') {
          const now = Date.now();
          db.prepare(
            `UPDATE rooms
             SET current_source_type = 'none', current_media_id = NULL, state_version = state_version + 1,
                 playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ?
             WHERE id = ?`
          ).run(now, roomId);
          const updated = db
            .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
            .get(roomId) as { state_version: number } | undefined;
          io.to(roomId).emit('stage:updated', {
            sourceType: 'none',
            mediaId: null,
            playback: {
              stateVersion: updated?.state_version ?? 1,
              paused: true,
              refPositionSec: 0,
              appliedAtServerMs: now,
              playbackRate: 1,
            },
          });
        }
      }

      io.to(roomId).emit('members:updated', getRoomMembers(db, coordinator, roomId));
    };

    socket.data.leaveRoomCleanup = leaveRoomCleanup;

    socket.on('clock:sync', (ack) => {
      try {
        if (typeof ack === 'function') {
          ack({ serverTimeMs: Date.now() });
        }
      } catch (err) {
        console.error('[socket clock:sync]', err);
      }
    });

    socket.on('room:join', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) {
          safeAck?.({ ok: false, error: 'Phiên đăng nhập đã hết hạn.' });
          return;
        }
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu tham gia phòng không hợp lệ.' });
          return;
        }
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Bạn không có quyền tham gia phòng này.' });
          return;
        }

        void socket.join(roomId);
        if (!joinedRooms.has(roomId)) {
          joinedRooms.add(roomId);
          coordinator.markOnline(roomId, session.memberKey);
        }

        const snapshot = buildRoomSnapshot(db, coordinator, config, roomId);
        if (!snapshot) {
          leaveRoomCleanup(roomId);
          safeAck?.({ ok: false, error: 'Phòng không tồn tại.' });
          return;
        }

        io.to(roomId).emit('members:updated', snapshot.members);
        safeAck?.({ ok: true, data: snapshot });
      } catch (err) {
        console.error('[socket room:join]', err);
      }
    });

    socket.on('room:leave', (payload) => {
      try {
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        leaveRoomCleanup(payload.roomId);
      } catch (err) {
        console.error('[socket room:leave]', err);
      }
    });

    socket.on('stage:set-source', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Dữ liệu chuyển nguồn không hợp lệ.' });
          return;
        }
        const { roomId, sourceType, mediaId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canControl) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển nguồn chiếu.' });
          return;
        }

        const validSources: StageSourceType[] = ['none', 'browser', 'image', 'mp4', 'document'];
        if (typeof sourceType !== 'string' || !validSources.includes(sourceType as StageSourceType)) {
          safeAck?.({ ok: false, error: 'Loại nguồn không hợp lệ.' });
          return;
        }

        let resolvedMediaId: string | null = null;
        if (sourceType === 'image' || sourceType === 'mp4' || sourceType === 'document') {
          if (typeof mediaId !== 'string' || !mediaId) {
            safeAck?.({ ok: false, error: 'Thiếu mediaId cho nguồn ảnh/MP4/tài liệu.' });
            return;
          }
          const asset = db
            .prepare(`SELECT id, kind, status FROM media_assets WHERE id = ? AND room_id = ?`)
            .get(mediaId, roomId) as
            | { id: string; kind: 'image' | 'mp4' | 'document'; status: string }
            | undefined;
          if (!asset || asset.status !== 'ready') {
            safeAck?.({ ok: false, error: 'Tệp media chưa sẵn sàng hoặc không tồn tại.' });
            return;
          }
          if (asset.kind !== sourceType) {
            safeAck?.({ ok: false, error: 'Loại tệp không khớp với nguồn chiếu.' });
            return;
          }
          resolvedMediaId = asset.id;
        }

        if (coordinator.getScreenShare(roomId).active) {
          const cleared = coordinator.clearScreenShare(roomId);
          io.to(roomId).emit('screenshare:status', cleared);
        }

        const initialPos = sourceType === 'document' ? 1 : 0;
        const now = Date.now();
        db.prepare(
          `UPDATE rooms
           SET current_source_type = ?, current_media_id = ?, state_version = state_version + 1,
               playback_paused = 1, playback_ref_pos = ?, playback_applied_at = ?
           WHERE id = ?`
        ).run(sourceType, resolvedMediaId, initialPos, now, roomId);

        const updated = db
          .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
          .get(roomId) as { state_version: number };

        coordinator.clearLiveStrokes(roomId);

        const playback: PlaybackState = {
          stateVersion: updated.state_version,
          paused: true,
          refPositionSec: initialPos,
          appliedAtServerMs: now,
          playbackRate: 1,
        };

        io.to(roomId).emit('stage:updated', {
          sourceType: sourceType as StageSourceType,
          mediaId: resolvedMediaId,
          playback,
        });
        io.to(roomId).emit('draw:clear-live');
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket stage:set-source]', err);
      }
    });

    socket.on('playback:command', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Lệnh phát không hợp lệ.' });
          return;
        }
        const { roomId, stateVersion, command, positionSec } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canControl) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển phát/tua.' });
          return;
        }
        if (command !== 'play' && command !== 'pause' && command !== 'seek') {
          safeAck?.({ ok: false, error: 'Lệnh phát không hợp lệ.' });
          return;
        }

        const room = db
          .prepare(`SELECT state_version, current_source_type, current_media_id FROM rooms WHERE id = ?`)
          .get(roomId) as
          | { state_version: number; current_source_type: string; current_media_id: string | null }
          | undefined;
        if (!room) {
          safeAck?.({ ok: false, error: 'Phòng không tồn tại.' });
          return;
        }
        if (stateVersion !== room.state_version) {
          safeAck?.({
            ok: false,
            error: 'Lệnh cũ bị bỏ qua do nguồn chiếu đã thay đổi.',
          });
          return;
        }

        let safePos = Math.max(0, typeof positionSec === 'number' && Number.isFinite(positionSec) ? positionSec : 0);
        let paused = command === 'pause' ? 1 : command === 'play' ? 0 : undefined;

        if (room.current_source_type === 'document') {
          const asset = room.current_media_id
            ? (db
                .prepare(`SELECT page_count FROM media_assets WHERE id = ?`)
                .get(room.current_media_id) as { page_count: number | null } | undefined)
            : undefined;
          const maxPages = Math.max(1, asset?.page_count ?? 1);
          safePos = Math.min(maxPages, Math.max(1, Math.round(safePos || 1)));
          paused = 1;
        }

        const now = Date.now();
        if (paused !== undefined) {
          db.prepare(
            `UPDATE rooms SET playback_paused = ?, playback_ref_pos = ?, playback_applied_at = ? WHERE id = ?`
          ).run(paused, safePos, now, roomId);
        } else {
          db.prepare(
            `UPDATE rooms SET playback_ref_pos = ?, playback_applied_at = ? WHERE id = ?`
          ).run(safePos, now, roomId);
        }

        const row = db
          .prepare(
            `SELECT state_version, playback_paused, playback_ref_pos, playback_applied_at FROM rooms WHERE id = ?`
          )
          .get(roomId) as {
          state_version: number;
          playback_paused: number;
          playback_ref_pos: number;
          playback_applied_at: number;
        };

        const broadcast: PlaybackBroadcastPayload = {
          stateVersion: row.state_version,
          paused: row.playback_paused === 1,
          refPositionSec: row.playback_ref_pos,
          appliedAtServerMs: row.playback_applied_at,
          playbackRate: 1,
          immediate: command === 'seek' || room.current_source_type === 'document',
        };

        io.to(roomId).emit('playback:state', broadcast);
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket playback:command]', err);
      }
    });

    socket.on('annotation:jump', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.annotationId !== 'string'
        ) {
          safeAck?.({ ok: false, error: 'Dữ liệu mở ghi chú không hợp lệ.' });
          return;
        }
        const { roomId, annotationId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canControl) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển để mở ghi chú chung.' });
          return;
        }

        const annotation = getAnnotationById(db, roomId, annotationId);
        if (!annotation) {
          safeAck?.({ ok: false, error: 'Không tìm thấy ghi chú.' });
          return;
        }

        if (!annotation.mediaId) {
          io.to(roomId).emit('annotation:focused', { annotation });
          safeAck?.({ ok: true });
          return;
        }

        const asset = db
          .prepare(`SELECT kind, status, page_count FROM media_assets WHERE id = ? AND room_id = ?`)
          .get(annotation.mediaId, roomId) as
          | { kind: 'image' | 'mp4' | 'document'; status: string; page_count: number | null }
          | undefined;
        if (!asset || asset.status !== 'ready') {
          safeAck?.({ ok: false, error: 'Tệp media của ghi chú đã bị xóa hoặc chưa sẵn sàng.' });
          return;
        }

        const maxPages = Math.max(1, asset.page_count ?? 1);
        const targetPos =
          asset.kind === 'document'
            ? Math.min(maxPages, Math.max(1, Math.round(annotation.timestampSec ?? 1)))
            : annotation.timestampSec ?? 0;

        applyRoomStageJump(roomId, asset.kind, annotation.mediaId, targetPos);
        io.to(roomId).emit('annotation:focused', { annotation });
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket annotation:jump]', err);
      }
    });

    socket.on('laser:move', (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        const { roomId, x, y, color, ts } = payload;
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
          return;
        }
        if (!hasRoomAccess(db, session, roomId)) return;
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canDraw) return;

        socket.to(roomId).volatile.emit('laser:move', {
          memberKey: session.memberKey,
          displayName: session.displayName,
          x: Math.min(1, Math.max(0, x)),
          y: Math.min(1, Math.max(0, y)),
          color: typeof color === 'string' && color.length <= 32 ? color : '#ef4444',
          ts: typeof ts === 'number' && Number.isFinite(ts) ? ts : Date.now(),
        });
      } catch (err) {
        console.error('[socket laser:move]', err);
      }
    });

    socket.on('laser:end', (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        socket.to(roomId).emit('laser:end', { memberKey: session.memberKey });
      } catch (err) {
        console.error('[socket laser:end]', err);
      }
    });

    socket.on('draw:live-stroke', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string' || !isRecord(payload.stroke)) {
          safeAck?.({ ok: false, error: 'Dữ liệu nét vẽ không hợp lệ.' });
          return;
        }
        const { roomId, stroke } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canDraw) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền vẽ.' });
          return;
        }

        const rawTool = stroke.tool;
        if (rawTool !== 'pen' && rawTool !== 'highlighter' && rawTool !== 'arrow' && rawTool !== 'rect') {
          safeAck?.({ ok: false, error: 'Công cụ vẽ không hợp lệ.' });
          return;
        }
        if (typeof stroke.color !== 'string' || stroke.color.length > 32) {
          safeAck?.({ ok: false, error: 'Màu vẽ không hợp lệ.' });
          return;
        }
        if (
          typeof stroke.width !== 'number' ||
          !Number.isFinite(stroke.width) ||
          stroke.width <= 0 ||
          stroke.width > 64
        ) {
          safeAck?.({ ok: false, error: 'Độ dày nét vẽ không hợp lệ.' });
          return;
        }
        if (!Array.isArray(stroke.points) || stroke.points.length === 0 || stroke.points.length > 2000) {
          safeAck?.({ ok: false, error: 'Số lượng điểm của nét vẽ không hợp lệ.' });
          return;
        }
        const cleanPts: Array<{ x: number; y: number }> = [];
        for (const p of stroke.points) {
          if (!isRecord(p) || typeof p.x !== 'number' || !Number.isFinite(p.x) || typeof p.y !== 'number' || !Number.isFinite(p.y)) {
            safeAck?.({ ok: false, error: 'Tọa độ nét vẽ không hợp lệ.' });
            return;
          }
          cleanPts.push({
            x: Math.min(1, Math.max(0, p.x)),
            y: Math.min(1, Math.max(0, p.y)),
          });
        }

        const normalized: Stroke = {
          id: typeof stroke.id === 'string' && stroke.id ? stroke.id : crypto.randomUUID(),
          tool: rawTool,
          color: stroke.color,
          width: stroke.width,
          points: cleanPts,
          authorKey: session.memberKey,
          authorName: session.displayName,
        };

        coordinator.addLiveStroke(roomId, normalized);
        socket.to(roomId).emit('draw:live-stroke', normalized);
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket draw:live-stroke]', err);
      }
    });

    socket.on('draw:undo-live', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu hoàn tác không hợp lệ.' });
          return;
        }
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canDraw) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền vẽ.' });
          return;
        }

        const removedId = coordinator.popLastOwnLiveStroke(roomId, session.memberKey);
        if (removedId) {
          io.to(roomId).emit('draw:stroke-removed', { strokeId: removedId });
        }
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket draw:undo-live]', err);
      }
    });

    socket.on('draw:clear-live', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu xóa nét vẽ không hợp lệ.' });
          return;
        }
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canDraw) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền xóa nét vẽ.' });
          return;
        }

        coordinator.clearLiveStrokes(roomId);
        io.to(roomId).emit('draw:clear-live');
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket draw:clear-live]', err);
      }
    });

    socket.on('member:permissions', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.memberKey !== 'string'
        ) {
          safeAck?.({ ok: false, error: 'Yêu cầu phân quyền không hợp lệ.' });
          return;
        }
        const { roomId, memberKey, canDraw, canControl } = payload;
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.isHost) {
          safeAck?.({ ok: false, error: 'Chỉ chủ phòng mới có thể cấp/thu hồi quyền.' });
          return;
        }

        const target = db
          .prepare(
            `SELECT role, can_draw, can_control FROM room_members WHERE room_id = ? AND member_key = ?`
          )
          .get(roomId, memberKey) as
          | { role: string; can_draw: number; can_control: number }
          | undefined;
        if (!target || target.role === 'host') {
          safeAck?.({ ok: false, error: 'Thành viên không hợp lệ.' });
          return;
        }

        const nextDraw = canDraw !== undefined ? (canDraw ? 1 : 0) : target.can_draw;
        const nextControl = canControl !== undefined ? (canControl ? 1 : 0) : target.can_control;

        db.prepare(
          `UPDATE room_members SET can_draw = ?, can_control = ? WHERE room_id = ? AND member_key = ?`
        ).run(nextDraw, nextControl, roomId, memberKey);

        if (nextControl !== target.can_control) {
          coordinator.closeNekoSocketsByRoomMember(roomId, memberKey);
        }
        if (nextControl === 0) {
          stopMemberScreenShareIfActive(io, db, coordinator, roomId, memberKey);
        }

        const members = getRoomMembers(db, coordinator, roomId);
        io.to(roomId).emit('members:updated', members);
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket member:permissions]', err);
      }
    });

    socket.on('neko:navigate', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.url !== 'string'
        ) {
          safeAck?.({ ok: false, error: 'URL điều hướng không hợp lệ.' });
          return;
        }
        const { roomId, url } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canControl) {
          safeAck?.({ ok: false, error: 'Bạn chưa có quyền điều khiển trình duyệt.' });
          return;
        }
        const check = validateExternalBrowserUrl(url);
        if (!check.ok || !check.url) {
          safeAck?.({ ok: false, error: check.error });
          return;
        }
        coordinator.setNekoUrl(roomId, check.url);
        const status = getNekoStatus(coordinator, config, roomId);
        io.to(roomId).emit('neko:status', status);
        safeAck?.({ ok: true, data: { url: check.url } });
      } catch (err) {
        console.error('[socket neko:navigate]', err);
      }
    });

    socket.on('chat:send', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.content !== 'string'
        ) {
          safeAck?.({ ok: false, error: 'Nội dung tin nhắn không hợp lệ.' });
          return;
        }
        const { roomId, content } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const clean = content.trim().slice(0, 500);
        if (!clean) {
          safeAck?.({ ok: false, error: 'Tin nhắn không được để trống.' });
          return;
        }
        const msg: ChatMessage = {
          id: crypto.randomUUID(),
          roomId,
          authorKey: session.memberKey,
          authorName: session.displayName,
          type: 'text',
          content: clean,
          createdAt: Date.now(),
        };
        db.prepare(
          `INSERT INTO chat_messages (id, room_id, author_key, author_name, type, content, created_at)
           VALUES (?, ?, ?, ?, 'text', ?, ?)`
        ).run(msg.id, msg.roomId, msg.authorKey, msg.authorName, msg.content, msg.createdAt);

        io.to(roomId).emit('chat:message', msg);
        safeAck?.({ ok: true, data: msg });
      } catch (err) {
        console.error('[socket chat:send]', err);
      }
    });

    socket.on('reaction:send', (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.emoji !== 'string'
        ) {
          return;
        }
        const { roomId, emoji } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const cleanEmoji = emoji.trim().slice(0, 8);
        if (!cleanEmoji) return;
        io.to(roomId).volatile.emit('reaction:burst', {
          id: crypto.randomUUID(),
          emoji: cleanEmoji,
          authorName: session.displayName,
          ts: Date.now(),
        });
      } catch (err) {
        console.error('[socket reaction:send]', err);
      }
    });

    socket.on('call:join', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu tham gia thoại không hợp lệ.' });
          return;
        }
        const { roomId, audioEnabled, videoEnabled } = payload;
        if (!hasRoomAccess(db, session, roomId) || !joinedRooms.has(roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền tham gia thoại phòng này.' });
          return;
        }
        const list = coordinator.joinCall(
          roomId,
          {
            memberKey: session.memberKey,
            displayName: session.displayName,
            audioEnabled: Boolean(audioEnabled),
            videoEnabled: Boolean(videoEnabled),
          },
          socket.id
        );
        io.to(roomId).emit('call:participants', list);
        safeAck?.({ ok: true, data: list });
      } catch (err) {
        console.error('[socket call:join]', err);
      }
    });

    socket.on('call:leave', (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const list = coordinator.leaveCall(roomId, session.memberKey);
        io.to(roomId).emit('call:participants', list);
      } catch (err) {
        console.error('[socket call:leave]', err);
      }
    });

    socket.on('call:media-state', (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        const { roomId, audioEnabled, videoEnabled } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const list = coordinator.updateCallMediaState(
          roomId,
          session.memberKey,
          Boolean(audioEnabled),
          Boolean(videoEnabled)
        );
        io.to(roomId).emit('call:participants', list);
      } catch (err) {
        console.error('[socket call:media-state]', err);
      }
    });

    socket.on('call:signal', async (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.toMemberKey !== 'string' ||
          (payload.signalType !== 'offer' && payload.signalType !== 'answer' && payload.signalType !== 'ice')
        ) {
          return;
        }
        const { roomId, toMemberKey, signalType, data } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const roomSockets = await io.in(roomId).fetchSockets();
        for (const target of roomSockets) {
          const targetSession = target.data.session as SessionInfo | undefined;
          if (targetSession && targetSession.memberKey === toMemberKey) {
            target.emit('call:signal', {
              fromMemberKey: session.memberKey,
              fromName: session.displayName,
              signalType,
              data,
            });
          }
        }
      } catch (err) {
        console.error('[socket call:signal]', err);
      }
    });

    socket.on('screenshare:start', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu chia sẻ màn hình không hợp lệ.' });
          return;
        }
        const { roomId, hasAudio, preset } = payload;
        if (!hasRoomAccess(db, session, roomId) || !joinedRooms.has(roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.canControl) {
          safeAck?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển để chia sẻ màn hình.' });
          return;
        }

        const safePreset = preset === 'detail' ? 'detail' : 'motion';
        const nextShare = {
          active: true,
          sharerKey: session.memberKey,
          sharerName: session.displayName,
          hasAudio: Boolean(hasAudio),
          preset: safePreset,
        } as const;
        coordinator.setScreenShare(roomId, nextShare, socket.id);
        coordinator.clearLiveStrokes(roomId);

        const now = Date.now();
        db.prepare(
          `UPDATE rooms
           SET current_source_type = 'screenshare', current_media_id = NULL, state_version = state_version + 1,
               playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ?
           WHERE id = ?`
        ).run(now, roomId);

        const updated = db
          .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
          .get(roomId) as { state_version: number } | undefined;

        const playback: PlaybackState = {
          stateVersion: updated?.state_version ?? 1,
          paused: true,
          refPositionSec: 0,
          appliedAtServerMs: now,
          playbackRate: 1,
        };

        io.to(roomId).emit('screenshare:status', nextShare);
        io.to(roomId).emit('stage:updated', {
          sourceType: 'screenshare',
          mediaId: null,
          playback,
        });
        io.to(roomId).emit('draw:clear-live');
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket screenshare:start]', err);
      }
    });

    socket.on('screenshare:stop', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Yêu cầu dừng chia sẻ màn hình không hợp lệ.' });
          return;
        }
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const cur = coordinator.getScreenShare(roomId);
        const perms = getMemberPermissions(db, roomId, session);
        const isAllowedStop =
          perms.isHost || (cur.active && cur.sharerKey === session.memberKey);
        if (!isAllowedStop) {
          safeAck?.({
            ok: false,
            error: 'Chỉ người đang chia sẻ hoặc chủ phòng mới có thể dừng chia sẻ màn hình.',
          });
          return;
        }

        const cleared = coordinator.clearScreenShare(roomId);
        io.to(roomId).emit('screenshare:status', cleared);

        const roomRow = db
          .prepare(`SELECT current_source_type FROM rooms WHERE id = ?`)
          .get(roomId) as { current_source_type: string } | undefined;
        if (roomRow?.current_source_type === 'screenshare') {
          const now = Date.now();
          db.prepare(
            `UPDATE rooms
             SET current_source_type = 'none', current_media_id = NULL, state_version = state_version + 1,
                 playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ?
             WHERE id = ?`
          ).run(now, roomId);
          const updated = db
            .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
            .get(roomId) as { state_version: number } | undefined;
          io.to(roomId).emit('stage:updated', {
            sourceType: 'none',
            mediaId: null,
            playback: {
              stateVersion: updated?.state_version ?? 1,
              paused: true,
              refPositionSec: 0,
              appliedAtServerMs: now,
              playbackRate: 1,
            },
          });
        }
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket screenshare:stop]', err);
      }
    });

    socket.on('screenshare:request-offer', async (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') return;
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const cur = coordinator.getScreenShare(roomId);
        if (!cur.active || !cur.sharerKey || cur.sharerKey === session.memberKey) return;

        const roomSockets = await io.in(roomId).fetchSockets();
        for (const target of roomSockets) {
          const targetSession = target.data.session as SessionInfo | undefined;
          if (targetSession && targetSession.memberKey === cur.sharerKey) {
            target.emit('screenshare:viewer-joined', {
              viewerKey: session.memberKey,
              viewerName: session.displayName,
            });
          }
        }
      } catch (err) {
        console.error('[socket screenshare:request-offer]', err);
      }
    });

    socket.on('screenshare:signal', async (payload) => {
      try {
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.toMemberKey !== 'string' ||
          (payload.signalType !== 'offer' && payload.signalType !== 'answer' && payload.signalType !== 'ice')
        ) {
          return;
        }
        const { roomId, toMemberKey, signalType, data } = payload;
        if (!hasRoomAccess(db, session, roomId)) return;
        const roomSockets = await io.in(roomId).fetchSockets();
        for (const target of roomSockets) {
          const targetSession = target.data.session as SessionInfo | undefined;
          if (targetSession && targetSession.memberKey === toMemberKey) {
            target.emit('screenshare:signal', {
              fromMemberKey: session.memberKey,
              fromName: session.displayName,
              signalType,
              data,
            });
          }
        }
      } catch (err) {
        console.error('[socket screenshare:signal]', err);
      }
    });

    socket.on('stage:propose-view', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (!isRecord(payload) || typeof payload.roomId !== 'string') {
          safeAck?.({ ok: false, error: 'Lời mời xem trang không hợp lệ.' });
          return;
        }
        const { roomId } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }

        const annotation =
          typeof payload.annotationId === 'string' && payload.annotationId
            ? getAnnotationById(db, roomId, payload.annotationId)
            : null;

        const resolvedMediaId = annotation?.mediaId ?? (typeof payload.mediaId === 'string' ? payload.mediaId : null);
        if (!resolvedMediaId) {
          safeAck?.({ ok: false, error: 'Cần chọn tệp ảnh, MP4 hoặc tài liệu sẵn sàng để mời xem.' });
          return;
        }

        const asset = db
          .prepare(`SELECT kind, original_name, page_count, status FROM media_assets WHERE id = ? AND room_id = ?`)
          .get(resolvedMediaId, roomId) as
          | {
              kind: 'image' | 'mp4' | 'document';
              original_name: string;
              page_count: number | null;
              status: string;
            }
          | undefined;
        if (!asset || asset.status !== 'ready') {
          safeAck?.({ ok: false, error: 'Tệp media không tồn tại hoặc chưa sẵn sàng trong phòng này.' });
          return;
        }

        const resolvedSource = asset.kind;
        const mediaName = asset.original_name;
        const maxPages = Math.max(1, asset.page_count ?? 1);

        const rawPos =
          typeof payload.positionSec === 'number' && Number.isFinite(payload.positionSec)
            ? payload.positionSec
            : annotation?.timestampSec ?? null;
        let safePos: number | null = null;
        if (resolvedSource === 'document') {
          safePos = Math.min(maxPages, Math.max(1, Math.round(rawPos ?? 1)));
        } else if (resolvedSource === 'mp4' && typeof rawPos === 'number' && Number.isFinite(rawPos)) {
          safePos = Math.max(0, Number(rawPos.toFixed(2)));
        }

        const rawNote = typeof payload.note === 'string' ? payload.note : annotation?.message ?? '';
        const noteText = rawNote.trim().slice(0, 140) || null;
        const proposal: ViewProposal = {
          id: crypto.randomUUID(),
          roomId,
          requesterKey: session.memberKey,
          requesterName: session.displayName,
          sourceType: resolvedSource,
          mediaId: resolvedMediaId,
          mediaName,
          positionSec: safePos,
          annotationId: annotation?.id ?? null,
          note: noteText,
          createdAt: Date.now(),
        };

        const nextList = coordinator.upsertViewProposal(roomId, proposal);
        io.to(roomId).emit('stage:proposals-updated', nextList);
        safeAck?.({ ok: true, data: { proposal } });
      } catch (err) {
        console.error('[socket stage:propose-view]', err);
      }
    });

    socket.on('stage:resolve-proposal', (payload, ack) => {
      try {
        const safeAck = typeof ack === 'function' ? ack : undefined;
        if (!ensureActiveSession()) return;
        if (
          !isRecord(payload) ||
          typeof payload.roomId !== 'string' ||
          typeof payload.proposalId !== 'string' ||
          typeof payload.accept !== 'boolean'
        ) {
          safeAck?.({ ok: false, error: 'Dữ liệu xử lý lời mời xem không hợp lệ.' });
          return;
        }
        const { roomId, proposalId, accept } = payload;
        if (!hasRoomAccess(db, session, roomId)) {
          safeAck?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
          return;
        }
        const perms = getMemberPermissions(db, roomId, session);
        if (!perms.isHost && !perms.canControl) {
          safeAck?.({ ok: false, error: 'Chỉ chủ phòng hoặc người điều khiển mới quyết định được lời mời xem.' });
          return;
        }

        const { proposal, remaining } = coordinator.takeViewProposal(roomId, proposalId);
        if (!proposal) {
          safeAck?.({ ok: false, error: 'Lời mời xem không còn tồn tại hoặc đã hết hạn.' });
          return;
        }

        if (accept) {
          const annotation = proposal.annotationId
            ? getAnnotationById(db, roomId, proposal.annotationId)
            : null;
          const targetMediaId = proposal.mediaId;
          if (!targetMediaId) {
            io.to(roomId).emit('stage:proposals-updated', remaining);
            safeAck?.({ ok: false, error: 'Lời mời xem không gắn tệp media hợp lệ.' });
            return;
          }

          const asset = db
            .prepare(`SELECT kind, status, page_count FROM media_assets WHERE id = ? AND room_id = ?`)
            .get(targetMediaId, roomId) as
            | { kind: 'image' | 'mp4' | 'document'; status: string; page_count: number | null }
            | undefined;
          if (!asset || asset.status !== 'ready') {
            io.to(roomId).emit('stage:proposals-updated', remaining);
            safeAck?.({ ok: false, error: 'Tệp media của lời mời đã bị xóa.' });
            return;
          }

          const targetSource = asset.kind;
          const maxPages = Math.max(1, asset.page_count ?? 1);
          const targetPos =
            targetSource === 'document'
              ? Math.min(maxPages, Math.max(1, Math.round(proposal.positionSec ?? 1)))
              : proposal.positionSec ?? 0;

          applyRoomStageJump(roomId, targetSource, targetMediaId, targetPos);
          if (annotation) {
            io.to(roomId).emit('annotation:focused', { annotation });
          }
        }

        io.to(roomId).emit('stage:proposals-updated', remaining);
        io.to(roomId).emit('stage:proposal-resolved', {
          proposalId,
          accept,
          requesterKey: proposal.requesterKey,
          resolverName: session.displayName,
        });
        safeAck?.({ ok: true });
      } catch (err) {
        console.error('[socket stage:resolve-proposal]', err);
      }
    });

    socket.on('disconnect', () => {
      try {
        for (const roomId of Array.from(joinedRooms)) {
          leaveRoomCleanup(roomId);
        }
      } catch (err) {
        console.error('[socket disconnect]', err);
      }
    });
  });

  return io;
}
