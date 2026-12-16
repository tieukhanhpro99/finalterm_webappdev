import type { DatabaseSync } from 'node:sqlite';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionInfo } from '@fauve/shared';
import {
  getSessionByRawToken,
  isSessionActive,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
} from './session.js';

export function getSessionFromRequest(db: DatabaseSync, req: FastifyRequest): SessionInfo | null {
  const cookieToken =
    req.cookies?.[SESSION_COOKIE_NAME] ??
    parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
  return getSessionByRawToken(db, cookieToken);
}

export function requireSession(
  db: DatabaseSync,
  req: FastifyRequest,
  reply: FastifyReply
): SessionInfo | null {
  const session = getSessionFromRequest(db, req);
  if (!session) {
    reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
    return null;
  }
  return session;
}

export function requireHostUser(
  db: DatabaseSync,
  req: FastifyRequest,
  reply: FastifyReply
): SessionInfo | null {
  const session = requireSession(db, req, reply);
  if (!session) return null;
  if (session.role !== 'host' || !session.userId) {
    reply.code(403).send({ error: 'Chỉ tài khoản chủ phòng mới có quyền thực hiện thao tác này.' });
    return null;
  }
  return session;
}

export function hasRoomAccess(
  db: DatabaseSync,
  session: SessionInfo,
  roomId: string
): boolean {
  if (!isSessionActive(db, session.sessionId)) {
    return false;
  }
  if (session.role === 'guest') {
    if (session.roomId !== roomId) return false;
    const member = db
      .prepare(`SELECT 1 FROM room_members WHERE room_id = ? AND member_key = ?`)
      .get(roomId, session.memberKey);
    return Boolean(member);
  }

  // Host user can access rooms they own or joined as a member
  const room = db
    .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
    .get(roomId) as { host_user_id: string } | undefined;
  if (!room) return false;
  if (room.host_user_id === session.userId) return true;

  const member = db
    .prepare(`SELECT 1 FROM room_members WHERE room_id = ? AND member_key = ?`)
    .get(roomId, session.memberKey);
  return Boolean(member);
}

export function assertRoomAccess(
  db: DatabaseSync,
  session: SessionInfo,
  roomId: string,
  reply: FastifyReply
): boolean {
  if (!hasRoomAccess(db, session, roomId)) {
    reply.code(403).send({ error: 'Bạn không có quyền truy cập tài nguyên của phòng này.' });
    return false;
  }
  return true;
}

export function getMemberPermissions(
  db: DatabaseSync,
  roomId: string,
  session: SessionInfo
): { isHost: boolean; canDraw: boolean; canControl: boolean } {
  if (!isSessionActive(db, session.sessionId)) {
    return { isHost: false, canDraw: false, canControl: false };
  }
  const room = db
    .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
    .get(roomId) as { host_user_id: string } | undefined;
  if (!room) {
    return { isHost: false, canDraw: false, canControl: false };
  }
  if (session.role === 'host' && session.userId === room.host_user_id) {
    return { isHost: true, canDraw: true, canControl: true };
  }
  const row = db
    .prepare(`SELECT can_draw, can_control FROM room_members WHERE room_id = ? AND member_key = ?`)
    .get(roomId, session.memberKey) as { can_draw: number; can_control: number } | undefined;
  if (!row) {
    return { isHost: false, canDraw: false, canControl: false };
  }
  return {
    isHost: false,
    canDraw: row.can_draw === 1,
    canControl: row.can_control === 1,
  };
}
