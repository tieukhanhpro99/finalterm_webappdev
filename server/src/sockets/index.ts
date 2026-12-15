import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import type {
  ChatMessage,
  ClientToServerEvents,
  PlaybackBroadcastPayload,
  PlaybackState,
  SavedAnnotation,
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

  io.on('connection', (socket) => {
    const session = socket.data.session as SessionInfo;
    const joinedRooms = socket.data.joinedRooms as Set<string>;

    socket.on('clock:sync', (ack) => {
      if (typeof ack === 'function') {
        ack({ serverTimeMs: Date.now() });
      }
    });

    socket.on('room:join', ({ roomId }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Bạn không có quyền tham gia phòng này.' });
        return;
      }

      socket.join(roomId);
      if (!joinedRooms.has(roomId)) {
        joinedRooms.add(roomId);
        coordinator.markOnline(roomId, session.memberKey);
      }

      const snapshot = buildRoomSnapshot(db, coordinator, config, roomId);
      if (!snapshot) {
        ack?.({ ok: false, error: 'Phòng không tồn tại.' });
        return;
      }

      io.to(roomId).emit('members:updated', snapshot.members);
      ack?.({ ok: true, data: snapshot });
    });

    socket.on('stage:set-source', ({ roomId, sourceType, mediaId }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển nguồn chiếu.' });
        return;
      }

      const validSources: StageSourceType[] = [
        'none',
        'browser',
        'image',
        'mp4',
        'document',
        'screenshare',
      ];
      if (!validSources.includes(sourceType)) {
        ack?.({ ok: false, error: 'Loại nguồn không hợp lệ.' });
        return;
      }

      let resolvedMediaId: string | null = null;
      if (sourceType === 'image' || sourceType === 'mp4' || sourceType === 'document') {
        if (!mediaId) {
          ack?.({ ok: false, error: 'Thiếu mediaId cho nguồn ảnh/MP4/tài liệu.' });
          return;
        }
        const asset = db
          .prepare(
            `SELECT id, kind, status FROM media_assets WHERE id = ? AND room_id = ?`
          )
          .get(mediaId, roomId) as
          | { id: string; kind: 'image' | 'mp4' | 'document'; status: string }
          | undefined;
        if (!asset || asset.status !== 'ready') {
          ack?.({ ok: false, error: 'Tệp media chưa sẵn sàng hoặc không tồn tại.' });
          return;
        }
        if (asset.kind !== sourceType) {
          ack?.({ ok: false, error: 'Loại tệp không khớp với nguồn chiếu.' });
          return;
        }
        resolvedMediaId = asset.id;
      }

      if (sourceType !== 'screenshare' && coordinator.getScreenShare(roomId).active) {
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
        sourceType,
        mediaId: resolvedMediaId,
        playback,
      });
      io.to(roomId).emit('draw:clear-live');
      ack?.({ ok: true });
    });

    socket.on('playback:command', (payload, ack) => {
      const { roomId, stateVersion, command, positionSec } = payload;
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển phát/tua.' });
        return;
      }

      const room = db
        .prepare(
          `SELECT state_version, current_source_type, current_media_id FROM rooms WHERE id = ?`
        )
        .get(roomId) as
        | { state_version: number; current_source_type: string; current_media_id: string | null }
        | undefined;
      if (!room) {
        ack?.({ ok: false, error: 'Phòng không tồn tại.' });
        return;
      }
      if (stateVersion !== room.state_version) {
        ack?.({
          ok: false,
          error: 'Lệnh cũ bị bỏ qua do nguồn chiếu đã thay đổi.',
        });
        return;
      }

      let safePos = Math.max(0, Number.isFinite(positionSec) ? positionSec : 0);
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
      ack?.({ ok: true });
    });

    socket.on('annotation:jump', ({ roomId, annotationId }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển để mở ghi chú chung.' });
        return;
      }

      const annotation = getAnnotationById(db, roomId, annotationId);
      if (!annotation) {
        ack?.({ ok: false, error: 'Không tìm thấy ghi chú.' });
        return;
      }

      let targetSource: StageSourceType = 'none';
      if (annotation.mediaId) {
        const asset = db
          .prepare(`SELECT kind FROM media_assets WHERE id = ? AND room_id = ?`)
          .get(annotation.mediaId, roomId) as { kind: 'image' | 'mp4' | 'document' } | undefined;
        if (!asset) {
          ack?.({ ok: false, error: 'Tệp media của ghi chú đã bị xóa.' });
          return;
        }
        targetSource = asset.kind;
      }

      const targetPos =
        targetSource === 'document'
          ? Math.max(1, Math.round(annotation.timestampSec ?? 1))
          : annotation.timestampSec ?? 0;

      applyRoomStageJump(roomId, targetSource, annotation.mediaId, targetPos);
      io.to(roomId).emit('annotation:focused', { annotation });
      ack?.({ ok: true });
    });

    socket.on('laser:move', ({ roomId, x, y, color, ts }) => {
      if (!hasRoomAccess(db, session, roomId)) return;
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canDraw) return;

      socket.to(roomId).volatile.emit('laser:move', {
        memberKey: session.memberKey,
        displayName: session.displayName,
        x: Math.min(1, Math.max(0, x)),
        y: Math.min(1, Math.max(0, y)),
        color,
        ts: ts ?? Date.now(),
      });
    });

    socket.on('laser:end', ({ roomId }) => {
      if (!hasRoomAccess(db, session, roomId)) return;
      socket.to(roomId).emit('laser:end', { memberKey: session.memberKey });
    });

    socket.on('draw:live-stroke', ({ roomId, stroke }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canDraw) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền vẽ.' });
        return;
      }

      const normalized: Stroke = {
        ...stroke,
        authorKey: session.memberKey,
        authorName: session.displayName,
        points: stroke.points.map((p) => ({
          x: Math.min(1, Math.max(0, p.x)),
          y: Math.min(1, Math.max(0, p.y)),
        })),
      };

      coordinator.addLiveStroke(roomId, normalized);
      socket.to(roomId).emit('draw:live-stroke', normalized);
      ack?.({ ok: true });
    });

    socket.on('draw:clear-live', ({ roomId }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canDraw) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền xóa nét vẽ.' });
        return;
      }

      coordinator.clearLiveStrokes(roomId);
      io.to(roomId).emit('draw:clear-live');
      ack?.({ ok: true });
    });

    socket.on('member:permissions', ({ roomId, memberKey, canDraw, canControl }, ack) => {
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.isHost) {
        ack?.({ ok: false, error: 'Chỉ chủ phòng mới có thể cấp/thu hồi quyền.' });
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
        ack?.({ ok: false, error: 'Thành viên không hợp lệ.' });
        return;
      }

      const nextDraw = canDraw !== undefined ? (canDraw ? 1 : 0) : target.can_draw;
      const nextControl = canControl !== undefined ? (canControl ? 1 : 0) : target.can_control;

      db.prepare(
        `UPDATE room_members SET can_draw = ?, can_control = ? WHERE room_id = ? AND member_key = ?`
      ).run(nextDraw, nextControl, roomId, memberKey);

      const members = getRoomMembers(db, coordinator, roomId);
      io.to(roomId).emit('members:updated', members);
      ack?.({ ok: true });
    });

    socket.on('neko:navigate', ({ roomId, url }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        ack?.({ ok: false, error: 'Bạn chưa có quyền điều khiển trình duyệt.' });
        return;
      }
      const check = validateExternalBrowserUrl(url);
      if (!check.ok || !check.url) {
        ack?.({ ok: false, error: check.error });
        return;
      }
      coordinator.setNekoUrl(roomId, check.url);
      const status = getNekoStatus(coordinator, config, roomId);
      io.to(roomId).emit('neko:status', status);
      ack?.({ ok: true, data: { url: check.url } });
    });

    socket.on('chat:send', ({ roomId, content }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const clean = (content ?? '').trim().slice(0, 500);
      if (!clean) {
        ack?.({ ok: false, error: 'Tin nhắn không được để trống.' });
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
      ack?.({ ok: true, data: msg });
    });

    socket.on('reaction:send', ({ roomId, emoji }) => {
      if (!hasRoomAccess(db, session, roomId)) return;
      const cleanEmoji = (emoji ?? '').trim().slice(0, 8);
      if (!cleanEmoji) return;
      io.to(roomId).volatile.emit('reaction:burst', {
        id: crypto.randomUUID(),
        emoji: cleanEmoji,
        authorName: session.displayName,
        ts: Date.now(),
      });
    });

    socket.on('call:join', ({ roomId, audioEnabled, videoEnabled }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền tham gia thoại phòng này.' });
        return;
      }
      const list = coordinator.joinCall(roomId, {
        memberKey: session.memberKey,
        displayName: session.displayName,
        audioEnabled: Boolean(audioEnabled),
        videoEnabled: Boolean(videoEnabled),
      });
      io.to(roomId).emit('call:participants', list);
      ack?.({ ok: true, data: list });
    });

    socket.on('call:leave', ({ roomId }) => {
      if (!hasRoomAccess(db, session, roomId)) return;
      const list = coordinator.leaveCall(roomId, session.memberKey);
      io.to(roomId).emit('call:participants', list);
    });

    socket.on('call:media-state', ({ roomId, audioEnabled, videoEnabled }) => {
      if (!hasRoomAccess(db, session, roomId)) return;
      const list = coordinator.updateCallMediaState(
        roomId,
        session.memberKey,
        Boolean(audioEnabled),
        Boolean(videoEnabled)
      );
      io.to(roomId).emit('call:participants', list);
    });

    socket.on('call:signal', async ({ roomId, toMemberKey, signalType, data }) => {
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
    });

    socket.on('screenshare:start', ({ roomId, hasAudio, preset }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        ack?.({ ok: false, error: 'Bạn chưa được cấp quyền điều khiển để chia sẻ màn hình.' });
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
      coordinator.setScreenShare(roomId, nextShare);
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
      ack?.({ ok: true });
    });

    socket.on('screenshare:stop', ({ roomId }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const cur = coordinator.getScreenShare(roomId);
      const perms = getMemberPermissions(db, roomId, session);
      if (cur.active && cur.sharerKey !== session.memberKey && !perms.isHost) {
        ack?.({ ok: false, error: 'Chỉ người đang chia sẻ hoặc chủ phòng mới có thể dừng chia sẻ màn hình.' });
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
      ack?.({ ok: true });
    });

    socket.on('screenshare:request-offer', async ({ roomId }) => {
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
    });

    socket.on('screenshare:signal', async ({ roomId, toMemberKey, signalType, data }) => {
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
    });

    socket.on('stage:propose-view', (payload, ack) => {
      const { roomId } = payload;
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }

      const annotation = payload.annotationId
        ? getAnnotationById(db, roomId, payload.annotationId)
        : null;

      let resolvedMediaId = annotation?.mediaId ?? payload.mediaId ?? null;
      let resolvedSource: 'image' | 'mp4' | 'document' =
        payload.sourceType === 'image' ||
        payload.sourceType === 'mp4' ||
        payload.sourceType === 'document'
          ? payload.sourceType
          : 'image';
      let mediaName: string | null = null;
      let maxPages = 1;

      if (resolvedMediaId) {
        const asset = db
          .prepare(`SELECT kind, original_name, page_count FROM media_assets WHERE id = ? AND room_id = ?`)
          .get(resolvedMediaId, roomId) as
          | { kind: 'image' | 'mp4' | 'document'; original_name: string; page_count: number | null }
          | undefined;
        if (!asset) {
          ack?.({ ok: false, error: 'Tệp media không tồn tại trong phòng này.' });
          return;
        }
        resolvedSource = asset.kind;
        mediaName = asset.original_name;
        maxPages = Math.max(1, asset.page_count ?? 1);
      }

      const rawPos = payload.positionSec ?? annotation?.timestampSec ?? null;
      let safePos: number | null = null;
      if (resolvedSource === 'document') {
        safePos = Math.min(maxPages, Math.max(1, Math.round(rawPos ?? 1)));
      } else if (resolvedSource === 'mp4' && typeof rawPos === 'number' && Number.isFinite(rawPos)) {
        safePos = Math.max(0, Number(rawPos.toFixed(2)));
      }

      const noteText = (payload.note ?? annotation?.message ?? '').trim().slice(0, 140) || null;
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
      ack?.({ ok: true, data: { proposal } });
    });

    socket.on('stage:resolve-proposal', ({ roomId, proposalId, accept }, ack) => {
      if (!hasRoomAccess(db, session, roomId)) {
        ack?.({ ok: false, error: 'Không có quyền truy cập phòng.' });
        return;
      }
      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.isHost && !perms.canControl) {
        ack?.({ ok: false, error: 'Chỉ chủ phòng hoặc người điều khiển mới quyết định được lời mời xem.' });
        return;
      }

      const { proposal, remaining } = coordinator.takeViewProposal(roomId, proposalId);
      if (!proposal) {
        ack?.({ ok: false, error: 'Lời mời xem không còn tồn tại hoặc đã hết hạn.' });
        return;
      }

      if (accept) {
        const annotation = proposal.annotationId
          ? getAnnotationById(db, roomId, proposal.annotationId)
          : null;
        let targetSource: StageSourceType = proposal.sourceType;
        const targetMediaId = proposal.mediaId;
        if (targetMediaId) {
          const asset = db
            .prepare(`SELECT kind FROM media_assets WHERE id = ? AND room_id = ?`)
            .get(targetMediaId, roomId) as { kind: 'image' | 'mp4' | 'document' } | undefined;
          if (!asset) {
            io.to(roomId).emit('stage:proposals-updated', remaining);
            ack?.({ ok: false, error: 'Tệp media của lời mời đã bị xóa.' });
            return;
          }
          targetSource = asset.kind;
        }
        const targetPos =
          targetSource === 'document'
            ? Math.max(1, Math.round(proposal.positionSec ?? 1))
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
      ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
      for (const roomId of joinedRooms) {
        coordinator.markOffline(roomId, session.memberKey);
        io.to(roomId).emit('members:updated', getRoomMembers(db, coordinator, roomId));
        if (!coordinator.isOnline(roomId, session.memberKey)) {
          const remainingCall = coordinator.leaveCall(roomId, session.memberKey);
          io.to(roomId).emit('call:participants', remainingCall);

          const curShare = coordinator.getScreenShare(roomId);
          if (curShare.active && curShare.sharerKey === session.memberKey) {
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
        }
      }
      joinedRooms.clear();
    });
  });

  return io;
}
