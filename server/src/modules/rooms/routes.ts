import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  ClientToServerEvents,
  RoomSummary,
  ServerToClientEvents,
} from '@fauve/shared';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';
import type { DockerNekoOrchestrator } from '../neko/dockerOrchestrator.js';
import { getRoomBrowserDiskKey, releaseNekoSession } from '../neko/profileManager.js';
import {
  getSessionFromRequest,
  hasRoomAccess,
  requireHostUser,
  requireSession,
} from '../auth/guards.js';
import {
  cleanupDeletedRoomSockets,
  kickMemberSocketsFromRoom,
  stopMemberScreenShareIfActive,
} from '../../sockets/index.js';
import {
  buildRoomSnapshot,
  getRoomMembers,
  RoomRuntimeCoordinator,
} from './roomState.js';

function generateRoomCode(db: DatabaseSync): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 15; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) {
      code += alphabet[bytes[i] % alphabet.length];
    }
    const exists = db.prepare(`SELECT 1 FROM rooms WHERE code = ?`).get(code);
    if (!exists) return code;
  }
  return crypto.randomUUID().slice(0, 6).toUpperCase();
}

export function registerRoomRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  paths: FauveStoragePaths,
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig,
  orchestrator: DockerNekoOrchestrator | null,
  getIO: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null
): void {
  fastify.get('/api/rooms', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;

    if (session.role === 'guest' && session.roomId) {
      const row = db
        .prepare(
          `SELECT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name, r.current_source_type, r.created_at
           FROM rooms r JOIN users u ON u.id = r.host_user_id WHERE r.id = ?`
        )
        .get(session.roomId) as
        | {
            id: string;
            code: string;
            name: string;
            host_user_id: string;
            host_name: string;
            current_source_type: RoomSummary['currentSourceType'];
            created_at: number;
          }
        | undefined;
      const rooms: RoomSummary[] = row
        ? [
            {
              id: row.id,
              code: row.code,
              name: row.name,
              hostUserId: row.host_user_id,
              hostName: row.host_name,
              currentSourceType: row.current_source_type,
              createdAt: row.created_at,
            },
          ]
        : [];
      return reply.send({ rooms });
    }

    const rows = db
      .prepare(
        `SELECT DISTINCT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name, r.current_source_type, r.created_at
         FROM rooms r
         JOIN users u ON u.id = r.host_user_id
         LEFT JOIN room_members m ON m.room_id = r.id AND m.member_key = ?
         WHERE r.host_user_id = ? OR m.member_key IS NOT NULL
         ORDER BY r.created_at DESC`
      )
      .all(session.memberKey, session.userId ?? '') as Array<{
      id: string;
      code: string;
      name: string;
      host_user_id: string;
      host_name: string;
      current_source_type: RoomSummary['currentSourceType'];
      created_at: number;
    }>;

    const rooms: RoomSummary[] = rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      hostUserId: r.host_user_id,
      hostName: r.host_name,
      currentSourceType: r.current_source_type,
      createdAt: r.created_at,
    }));

    return reply.send({ rooms });
  });

  fastify.post<{ Body: { name?: unknown } }>('/api/rooms', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    if (req.body?.name !== undefined && typeof req.body.name !== 'string') {
      return reply.code(400).send({ error: 'Tên phòng không hợp lệ.' });
    }
    const name = ((req.body?.name as string | undefined) ?? '').trim().slice(0, 60) || `Phòng của ${session.displayName}`;
    const roomId = crypto.randomUUID();
    const code = generateRoomCode(db);
    const now = Date.now();

    db.prepare(
      `INSERT INTO rooms (id, code, name, host_user_id, current_source_type, current_media_id, state_version, playback_paused, playback_ref_pos, playback_applied_at, created_at)
       VALUES (?, ?, ?, ?, 'none', NULL, 1, 1, 0, ?, ?)`
    ).run(roomId, code, name, session.userId, now, now);

    db.prepare(
      `INSERT INTO room_members (room_id, member_key, user_id, display_name, role, can_draw, can_control, joined_at)
       VALUES (?, ?, ?, ?, 'host', 1, 1, ?)`
    ).run(roomId, session.memberKey, session.userId, session.displayName, now);

    const snapshot = buildRoomSnapshot(db, coordinator, config, roomId);
    return reply.code(201).send({ room: snapshot?.room, snapshot });
  });

  fastify.get<{ Params: { code: string } }>('/api/rooms/:code', async (req, reply) => {
    const code = req.params.code.trim().toUpperCase();
    const row = db
      .prepare(
        `SELECT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name, r.current_source_type, r.created_at
         FROM rooms r JOIN users u ON u.id = r.host_user_id WHERE r.code = ?`
      )
      .get(code) as
      | {
          id: string;
          code: string;
          name: string;
          host_user_id: string;
          host_name: string;
          current_source_type: RoomSummary['currentSourceType'];
          created_at: number;
        }
      | undefined;

    if (!row) {
      return reply.code(404).send({ error: 'Phòng không tồn tại.' });
    }

    const session = getSessionFromRequest(db, req);
    const publicInfo: RoomSummary = {
      id: row.id,
      code: row.code,
      name: row.name,
      hostUserId: row.host_user_id,
      hostName: row.host_name,
      currentSourceType: row.current_source_type,
      createdAt: row.created_at,
    };

    if (!session || !hasRoomAccess(db, session, row.id)) {
      return reply.send({ room: publicInfo, requiresJoin: true });
    }

    const snapshot = buildRoomSnapshot(db, coordinator, config, row.id);
    return reply.send({ room: publicInfo, snapshot, requiresJoin: false });
  });

  fastify.patch<{
    Params: { roomId: string; memberKey: string };
    Body: { canDraw?: boolean; canControl?: boolean };
  }>('/api/rooms/:roomId/members/:memberKey/permissions', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    const { roomId, memberKey } = req.params;
    const room = db
      .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
      .get(roomId) as { host_user_id: string } | undefined;

    if (!room) {
      return reply.code(404).send({ error: 'Phòng không tồn tại.' });
    }
    if (room.host_user_id !== session.userId) {
      return reply.code(403).send({ error: 'Chỉ chủ phòng mới có quyền cấp/thu hồi quyền.' });
    }

    const target = db
      .prepare(`SELECT role, can_draw, can_control FROM room_members WHERE room_id = ? AND member_key = ?`)
      .get(roomId, memberKey) as { role: string; can_draw: number; can_control: number } | undefined;

    if (!target) {
      return reply.code(404).send({ error: 'Không tìm thấy thành viên trong phòng.' });
    }
    if (target.role === 'host') {
      return reply.code(400).send({ error: 'Không thể thu hồi quyền của chủ phòng.' });
    }

    const nextDraw = req.body?.canDraw !== undefined ? (req.body.canDraw ? 1 : 0) : target.can_draw;
    const nextControl =
      req.body?.canControl !== undefined ? (req.body.canControl ? 1 : 0) : target.can_control;

    db.prepare(
      `UPDATE room_members SET can_draw = ?, can_control = ? WHERE room_id = ? AND member_key = ?`
    ).run(nextDraw, nextControl, roomId, memberKey);

    if (nextControl !== target.can_control) {
      coordinator.closeNekoSocketsByRoomMember(roomId, memberKey);
    }
    if (nextControl === 0) {
      stopMemberScreenShareIfActive(getIO?.() ?? null, db, coordinator, roomId, memberKey);
    }

    const members = getRoomMembers(db, coordinator, roomId);
    getIO()?.to(roomId).emit('members:updated', members);
    return reply.send({ members });
  });

  fastify.patch<{
    Params: { roomId: string };
    Body: { name?: unknown };
  }>('/api/rooms/:roomId', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    if (req.body?.name !== undefined && typeof req.body.name !== 'string') {
      return reply.code(400).send({ error: 'Tên phòng không hợp lệ.' });
    }
    const { roomId } = req.params;
    const name = ((req.body?.name as string | undefined) ?? '').trim();
    if (name.length < 1 || name.length > 60) {
      return reply.code(400).send({ error: 'Tên phòng cần dài 1–60 ký tự.' });
    }

    const row = db
      .prepare(
        `SELECT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name, r.current_source_type, r.created_at
         FROM rooms r JOIN users u ON u.id = r.host_user_id WHERE r.id = ?`
      )
      .get(roomId) as
      | {
          id: string;
          code: string;
          name: string;
          host_user_id: string;
          host_name: string;
          current_source_type: RoomSummary['currentSourceType'];
          created_at: number;
        }
      | undefined;
    if (!row) {
      return reply.code(404).send({ error: 'Phòng không tồn tại.' });
    }
    if (row.host_user_id !== session.userId) {
      return reply.code(403).send({ error: 'Chỉ chủ phòng mới có thể đổi tên phòng.' });
    }

    db.prepare(`UPDATE rooms SET name = ? WHERE id = ?`).run(name, roomId);
    const updated: RoomSummary = {
      id: row.id,
      code: row.code,
      name,
      hostUserId: row.host_user_id,
      hostName: row.host_name,
      currentSourceType: row.current_source_type,
      createdAt: row.created_at,
    };
    getIO()?.to(roomId).emit('room:updated', { room: updated });
    return reply.send({ room: updated });
  });

  fastify.post<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/regenerate-code',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;

      const { roomId } = req.params;
      const row = db
        .prepare(
          `SELECT r.id, r.code, r.name, r.host_user_id, u.display_name AS host_name, r.current_source_type, r.created_at
           FROM rooms r JOIN users u ON u.id = r.host_user_id WHERE r.id = ?`
        )
        .get(roomId) as
        | {
            id: string;
            code: string;
            name: string;
            host_user_id: string;
            host_name: string;
            current_source_type: RoomSummary['currentSourceType'];
            created_at: number;
          }
        | undefined;
      if (!row) {
        return reply.code(404).send({ error: 'Phòng không tồn tại.' });
      }
      if (row.host_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Chỉ chủ phòng mới có thể đổi mã mời.' });
      }

      const nextCode = generateRoomCode(db);
      db.prepare(`UPDATE rooms SET code = ? WHERE id = ?`).run(nextCode, roomId);
      const updated: RoomSummary = {
        id: row.id,
        code: nextCode,
        name: row.name,
        hostUserId: row.host_user_id,
        hostName: row.host_name,
        currentSourceType: row.current_source_type,
        createdAt: row.created_at,
      };
      getIO()?.to(roomId).emit('room:updated', { room: updated });
      return reply.send({ room: updated });
    }
  );

  fastify.delete<{ Params: { roomId: string } }>('/api/rooms/:roomId', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    const { roomId } = req.params;
    const room = db
      .prepare(`SELECT id, host_user_id FROM rooms WHERE id = ?`)
      .get(roomId) as { id: string; host_user_id: string } | undefined;
    if (!room) {
      return reply.code(404).send({ error: 'Phòng không tồn tại.' });
    }
    if (room.host_user_id !== session.userId) {
      return reply.code(403).send({ error: 'Chỉ chủ phòng mới có quyền xóa phòng.' });
    }

    await releaseNekoSession(db, coordinator, orchestrator, roomId);
    getIO()?.to(roomId).emit('room:deleted', { roomId });

    // Collect disk artifacts associated with this room before CASCADE delete
    const mediaRows = db
      .prepare(`SELECT id, kind, storage_key FROM media_assets WHERE room_id = ?`)
      .all(roomId) as Array<{ id: string; kind: string; storage_key: string }>;
    const tusRows = db
      .prepare(`SELECT tmp_path FROM tus_uploads WHERE room_id = ?`)
      .all(roomId) as Array<{ tmp_path: string }>;
    const annRows = db
      .prepare(`SELECT preview_key FROM annotations WHERE room_id = ? AND preview_key IS NOT NULL`)
      .all(roomId) as Array<{ preview_key: string }>;

    db.prepare(`UPDATE sessions SET revoked_at = ? WHERE room_id = ? AND revoked_at IS NULL`).run(
      Date.now(),
      roomId
    );
    cleanupDeletedRoomSockets(getIO?.() ?? null, roomId);
    db.prepare(`DELETE FROM rooms WHERE id = ?`).run(roomId);
    coordinator.clearRoomRuntime(roomId);

    for (const m of mediaRows) {
      fs.rmSync(path.join(paths.readyUploadsDir, m.storage_key), { force: true });
      if (m.kind === 'document') {
        fs.rmSync(path.join(paths.docsDir, `doc_${m.id}`), { recursive: true, force: true });
      }
    }
    for (const t of tusRows) {
      fs.rmSync(t.tmp_path, { force: true });
    }
    for (const a of annRows) {
      fs.rmSync(path.join(paths.previewsDir, a.preview_key), { force: true });
    }
    const roomProfileDir = path.join(paths.profilesDir, getRoomBrowserDiskKey(roomId));
    fs.rmSync(roomProfileDir, { recursive: true, force: true });

    return reply.send({ ok: true });
  });

  fastify.delete<{ Params: { roomId: string; memberKey: string } }>(
    '/api/rooms/:roomId/members/:memberKey',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;

      const { roomId, memberKey } = req.params;
      const room = db
        .prepare(`SELECT host_user_id, current_source_type FROM rooms WHERE id = ?`)
        .get(roomId) as { host_user_id: string; current_source_type: string } | undefined;
      if (!room) {
        return reply.code(404).send({ error: 'Phòng không tồn tại.' });
      }
      if (room.host_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Chỉ chủ phòng mới có quyền mời thành viên ra khỏi phòng.' });
      }

      const target = db
        .prepare(`SELECT role FROM room_members WHERE room_id = ? AND member_key = ?`)
        .get(roomId, memberKey) as { role: string } | undefined;
      if (!target) {
        return reply.code(404).send({ error: 'Không tìm thấy thành viên trong phòng.' });
      }
      if (target.role === 'host') {
        return reply.code(400).send({ error: 'Không thể xóa chủ phòng.' });
      }

      db.prepare(`DELETE FROM room_members WHERE room_id = ? AND member_key = ?`).run(
        roomId,
        memberKey
      );
      db.prepare(
        `UPDATE sessions SET revoked_at = ? WHERE room_id = ? AND member_key = ? AND role = 'guest' AND revoked_at IS NULL`
      ).run(Date.now(), roomId, memberKey);

      const io = getIO();
      const updatedCall = coordinator.leaveCall(roomId, memberKey);
      io?.to(roomId).emit('call:participants', updatedCall);

      const currentShare = coordinator.getScreenShare(roomId);
      if (currentShare.active && currentShare.sharerKey === memberKey) {
        const cleared = coordinator.clearScreenShare(roomId);
        io?.to(roomId).emit('screenshare:status', cleared);
        if (room.current_source_type === 'screenshare') {
          const now = Date.now();
          db.prepare(
            `UPDATE rooms SET current_source_type = 'none', current_media_id = NULL, state_version = state_version + 1, playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ? WHERE id = ?`
          ).run(now, roomId);
          const v = db
            .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
            .get(roomId) as { state_version: number };
          io?.to(roomId).emit('stage:updated', {
            sourceType: 'none',
            mediaId: null,
            playback: {
              stateVersion: v.state_version,
              paused: true,
              refPositionSec: 0,
              appliedAtServerMs: now,
              playbackRate: 1,
            },
          });
        }
      }

      io?.to(roomId).emit('member:kicked', { memberKey });
      if (io) {
        kickMemberSocketsFromRoom(io, coordinator, roomId, memberKey);
      }
      coordinator.closeNekoSocketsByRoomMember(roomId, memberKey);
      const members = getRoomMembers(db, coordinator, roomId);
      io?.to(roomId).emit('members:updated', members);

      return reply.send({ ok: true, members });
    }
  );
}
