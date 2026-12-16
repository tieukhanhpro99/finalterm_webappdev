import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  BrowserProfileInfo,
  ClientToServerEvents,
  ServerToClientEvents,
} from '@fauve/shared';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';
import type { RoomRuntimeCoordinator } from '../rooms/roomState.js';
import type { DockerNekoOrchestrator } from '../neko/dockerOrchestrator.js';
import { getRoomBrowserDiskKey } from '../neko/profileManager.js';
import {
  disconnectSessionSockets,
  disconnectUserSockets,
  updateUserDisplayNameOnSockets,
} from '../../sockets/index.js';
import { hashPasswordAsync, verifyPasswordAsync } from './password.js';
import {
  clearSessionCookie,
  createSession,
  revokeSession,
  setSessionCookie,
} from './session.js';
import { getSessionFromRequest, requireHostUser, requireSession } from './guards.js';

async function getDirSizeBytesAsync(dirPath: string): Promise<number> {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += (await fs.promises.stat(full)).size;
        } catch {
          // ignore
        }
      }
    }
  }
  return total;
}

const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 30;

function createAuthRateLimiter() {
  const buckets = new Map<string, number[]>();
  return (key: string): boolean => {
    if (process.env.NODE_ENV === 'test') return true;
    const now = Date.now();
    const cutoff = now - AUTH_WINDOW_MS;
    const list = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (list.length >= AUTH_MAX_ATTEMPTS) {
      buckets.set(key, list);
      return false;
    }
    list.push(now);
    buckets.set(key, list);
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.every((ts) => ts <= cutoff)) buckets.delete(k);
      }
    }
    return true;
  };
}

export function registerAuthRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  config: ServerConfig,
  paths: FauveStoragePaths,
  coordinator?: RoomRuntimeCoordinator,
  getIO?: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null,
  orchestrator?: DockerNekoOrchestrator | null
): void {
  const checkAuthRate = createAuthRateLimiter();

  fastify.post<{
    Body: { username?: unknown; password?: unknown; displayName?: unknown; email?: unknown };
  }>('/api/auth/register', async (req, reply) => {
    if (!checkAuthRate(`reg:${req.ip}`)) {
      return reply.code(429).send({ error: 'Thao tác quá nhanh, vui lòng thử lại sau ít phút.' });
    }
    const rawUsername = req.body?.username;
    const rawPassword = req.body?.password;
    const rawDisplay = req.body?.displayName;
    const rawEmailInput = req.body?.email;

    if (
      (rawUsername !== undefined && typeof rawUsername !== 'string') ||
      (rawPassword !== undefined && typeof rawPassword !== 'string') ||
      (rawDisplay !== undefined && typeof rawDisplay !== 'string') ||
      (rawEmailInput !== undefined && rawEmailInput !== null && typeof rawEmailInput !== 'string')
    ) {
      return reply.code(400).send({ error: 'Dữ liệu đăng ký không hợp lệ.' });
    }

    const username = (rawUsername ?? '').trim().toLowerCase();
    const password = rawPassword ?? '';
    const displayName = ((rawDisplay ?? '').trim() || username).slice(0, 40);
    const rawEmail = (rawEmailInput ?? '').trim().toLowerCase();
    const email = rawEmail.length > 0 ? rawEmail : null;

    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return reply.code(400).send({
        error: 'Tên đăng nhập dài 3–32 ký tự, chỉ gồm chữ thường, số, ., _, -.',
      });
    }
    if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return reply.code(400).send({ error: 'Địa chỉ email không hợp lệ.' });
    }
    if (password.length < 6) {
      return reply.code(400).send({ error: 'Mật khẩu tối thiểu 6 ký tự.' });
    }

    const existing = db
      .prepare(`SELECT id FROM users WHERE username = ?`)
      .get(username);
    if (existing) {
      return reply.code(409).send({ error: 'Tên đăng nhập đã tồn tại.' });
    }
    if (email !== null) {
      const emailTaken = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
      if (emailTaken) {
        return reply.code(409).send({ error: 'Email này đã được sử dụng.' });
      }
    }

    const userId = crypto.randomUUID();
    const profileId = crypto.randomUUID();
    const diskKey = `profile_${username}_${userId.slice(0, 8)}`;
    const now = Date.now();
    const passwordHash = await hashPasswordAsync(password);

    try {
      db.prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(userId, username, displayName, email, passwordHash, now);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE') || msg.includes('SQLITE_CONSTRAINT')) {
        return reply.code(409).send({ error: 'Tên đăng nhập hoặc email đã tồn tại.' });
      }
      throw err;
    }

    db.prepare(
      `INSERT INTO browser_profiles (id, owner_user_id, disk_key, active_room_id, locked_at, created_at)
       VALUES (?, ?, ?, NULL, NULL, ?)`
    ).run(profileId, userId, diskKey, now);

    const { rawToken, session } = createSession(db, {
      role: 'host',
      userId,
      username,
      email,
      memberKey: `user:${userId}`,
      displayName,
      ttlMs: config.sessionTtlMs,
    });

    setSessionCookie(reply, rawToken, config, config.sessionTtlMs);
    return reply.code(201).send({ session });
  });

  fastify.post<{
    Body: { username?: unknown; password?: unknown };
  }>('/api/auth/login', async (req, reply) => {
    if (!checkAuthRate(`login:${req.ip}`)) {
      return reply.code(429).send({ error: 'Thử đăng nhập quá nhiều lần, vui lòng đợi ít phút.' });
    }
    const rawLogin = req.body?.username;
    const rawPassword = req.body?.password;
    if (
      (rawLogin !== undefined && typeof rawLogin !== 'string') ||
      (rawPassword !== undefined && typeof rawPassword !== 'string')
    ) {
      return reply.code(400).send({ error: 'Dữ liệu đăng nhập không hợp lệ.' });
    }
    const loginKey = (rawLogin ?? '').trim().toLowerCase();
    const password = rawPassword ?? '';

    const user = db
      .prepare(
        `SELECT id, username, display_name, email, password_hash
         FROM users WHERE username = ? OR lower(email) = ?`
      )
      .get(loginKey, loginKey) as
      | {
          id: string;
          username: string;
          display_name: string;
          email: string | null;
          password_hash: string;
        }
      | undefined;

    if (!user || !(await verifyPasswordAsync(password, user.password_hash))) {
      return reply.code(401).send({ error: 'Sai tên đăng nhập/email hoặc mật khẩu.' });
    }

    const { rawToken, session } = createSession(db, {
      role: 'host',
      userId: user.id,
      username: user.username,
      email: user.email ?? null,
      memberKey: `user:${user.id}`,
      displayName: user.display_name,
      ttlMs: config.sessionTtlMs,
    });

    setSessionCookie(reply, rawToken, config, config.sessionTtlMs);
    return reply.send({ session });
  });

  fastify.post('/api/auth/logout', async (req, reply) => {
    const session = getSessionFromRequest(db, req);
    if (session) {
      revokeSession(db, session.sessionId);
      const io = getIO?.();
      if (io) disconnectSessionSockets(io, session.sessionId);
      coordinator?.closeNekoSocketsBySession(session.sessionId);
    }
    clearSessionCookie(reply, config);
    return reply.send({ ok: true });
  });

  fastify.get('/api/auth/me', async (req, reply) => {
    const session = getSessionFromRequest(db, req);
    if (!session) {
      return reply.code(401).send({ error: 'Chưa đăng nhập.' });
    }
    return reply.send({ session });
  });

  fastify.patch<{
    Body: { displayName?: string; email?: string | null };
  }>('/api/auth/account', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    const current = db
      .prepare(`SELECT id, username, display_name, email FROM users WHERE id = ?`)
      .get(session.userId) as
      | { id: string; username: string; display_name: string; email: string | null }
      | undefined;
    if (!current) {
      return reply.code(404).send({ error: 'Tài khoản không tồn tại.' });
    }

    let nextDisplayName = current.display_name;
    if (req.body?.displayName !== undefined) {
      if (typeof req.body.displayName !== 'string') {
        return reply.code(400).send({ error: 'Tên hiển thị không hợp lệ.' });
      }
      const trimmed = req.body.displayName.trim();
      if (trimmed.length < 1 || trimmed.length > 40) {
        return reply.code(400).send({ error: 'Tên hiển thị cần dài 1–40 ký tự.' });
      }
      nextDisplayName = trimmed;
    }

    let nextEmail = current.email;
    if (req.body?.email !== undefined) {
      if (req.body.email !== null && typeof req.body.email !== 'string') {
        return reply.code(400).send({ error: 'Địa chỉ email không hợp lệ.' });
      }
      const rawEmail = (req.body.email ?? '').trim().toLowerCase();
      if (rawEmail.length === 0) {
        nextEmail = null;
      } else {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
          return reply.code(400).send({ error: 'Địa chỉ email không hợp lệ.' });
        }
        const conflict = db
          .prepare(`SELECT id FROM users WHERE email = ? AND id != ?`)
          .get(rawEmail, session.userId);
        if (conflict) {
          return reply.code(409).send({ error: 'Email này đã được sử dụng.' });
        }
        nextEmail = rawEmail;
      }
    }

    db.prepare(`UPDATE users SET display_name = ?, email = ? WHERE id = ?`).run(
      nextDisplayName,
      nextEmail,
      session.userId
    );
    db.prepare(`UPDATE sessions SET display_name = ? WHERE user_id = ? AND revoked_at IS NULL`).run(
      nextDisplayName,
      session.userId
    );
    db.prepare(`UPDATE room_members SET display_name = ? WHERE user_id = ?`).run(
      nextDisplayName,
      session.userId
    );

    const io = getIO?.();
    if (io && coordinator) {
      updateUserDisplayNameOnSockets(io, db, coordinator, session.userId, nextDisplayName);
    }

    return reply.send({
      session: {
        ...session,
        displayName: nextDisplayName,
        email: nextEmail,
      },
    });
  });

  fastify.post<{
    Body: { currentPassword?: unknown; newPassword?: unknown };
  }>('/api/auth/change-password', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;
    if (!checkAuthRate(`chgpw:${session.userId}`)) {
      return reply.code(429).send({ error: 'Thao tác quá nhanh, vui lòng thử lại sau ít phút.' });
    }

    const rawCur = req.body?.currentPassword;
    const rawNew = req.body?.newPassword;
    if (
      (rawCur !== undefined && typeof rawCur !== 'string') ||
      (rawNew !== undefined && typeof rawNew !== 'string')
    ) {
      return reply.code(400).send({ error: 'Dữ liệu mật khẩu không hợp lệ.' });
    }
    const currentPassword = rawCur ?? '';
    const newPassword = rawNew ?? '';

    if (newPassword.length < 6) {
      return reply.code(400).send({ error: 'Mật khẩu mới tối thiểu 6 ký tự.' });
    }

    const user = db
      .prepare(`SELECT password_hash FROM users WHERE id = ?`)
      .get(session.userId) as { password_hash: string } | undefined;
    if (!user || !(await verifyPasswordAsync(currentPassword, user.password_hash))) {
      return reply.code(401).send({ error: 'Mật khẩu hiện tại không đúng.' });
    }

    const nextHash = await hashPasswordAsync(newPassword);
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(nextHash, session.userId);

    const revoked = db
      .prepare(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL`
      )
      .run(Date.now(), session.userId, session.sessionId);

    const io = getIO?.();
    if (io) disconnectUserSockets(io, session.userId, session.sessionId);
    coordinator?.closeNekoSocketsByUser(session.userId, session.sessionId);

    return reply.send({ ok: true, revokedOtherSessions: Number(revoked.changes ?? 0) });
  });

  fastify.post('/api/auth/logout-all', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    const revoked = db
      .prepare(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL`
      )
      .run(Date.now(), session.userId, session.sessionId);

    const io = getIO?.();
    if (io) disconnectUserSockets(io, session.userId, session.sessionId);
    coordinator?.closeNekoSocketsByUser(session.userId, session.sessionId);

    return reply.send({ ok: true, revokedOtherSessions: Number(revoked.changes ?? 0) });
  });

  fastify.get('/api/profile', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    const profile = db
      .prepare(
        `SELECT id, owner_user_id, disk_key, active_room_id, locked_at, created_at
         FROM browser_profiles WHERE owner_user_id = ? LIMIT 1`
      )
      .get(session.userId) as
      | {
          id: string;
          owner_user_id: string;
          disk_key: string;
          active_room_id: string | null;
          locked_at: number | null;
          created_at: number;
        }
      | undefined;

    if (!profile) {
      return reply.code(404).send({ error: 'Không tìm thấy hồ sơ trình duyệt.' });
    }

    const ownedRooms = db
      .prepare(`SELECT id FROM rooms WHERE host_user_id = ?`)
      .all(session.userId) as Array<{ id: string }>;

    let activeRoomId: string | null = null;
    let totalBytes = 0;
    const seenKeys = new Set<string>();
    for (const r of ownedRooms) {
      if (!activeRoomId && (coordinator?.getNekoEntry(r.id) || orchestrator?.isRoomStarting(r.id))) {
        activeRoomId = r.id;
      }
      const diskKey = getRoomBrowserDiskKey(r.id);
      if (!seenKeys.has(diskKey)) {
        seenKeys.add(diskKey);
        totalBytes += await getDirSizeBytesAsync(path.join(paths.profilesDir, diskKey));
      }
    }
    if (!seenKeys.has(profile.disk_key)) {
      totalBytes += await getDirSizeBytesAsync(path.join(paths.profilesDir, profile.disk_key));
    }

    const info: BrowserProfileInfo = {
      id: profile.id,
      ownerUserId: profile.owner_user_id,
      diskKey: profile.disk_key,
      activeRoomId,
      lockedAt: activeRoomId ? Date.now() : null,
      createdAt: profile.created_at,
      profileBytes: totalBytes,
    };

    return reply.send({ profile: info });
  });

  fastify.delete('/api/profile/reset', async (req, reply) => {
    const session = requireHostUser(db, req, reply);
    if (!session || !session.userId) return;

    if (config.nekoMode === 'single') {
      return reply.code(409).send({
        error: 'Chế độ single dùng chung một volume trình duyệt; đặt lại hồ sơ theo từng phòng chỉ khả dụng ở chế độ docker.',
      });
    }

    const profile = db
      .prepare(
        `SELECT id, disk_key, active_room_id FROM browser_profiles WHERE owner_user_id = ? LIMIT 1`
      )
      .get(session.userId) as
      | { id: string; disk_key: string; active_room_id: string | null }
      | undefined;

    if (!profile) {
      return reply.code(404).send({ error: 'Không tìm thấy hồ sơ trình duyệt.' });
    }

    const ownedRooms = db
      .prepare(`SELECT id FROM rooms WHERE host_user_id = ?`)
      .all(session.userId) as Array<{ id: string }>;

    const isActiveInAnyOwnedRoom = ownedRooms.some(
      (r) => Boolean(coordinator?.getNekoEntry(r.id) || orchestrator?.isRoomStarting(r.id))
    );
    if (isActiveInAnyOwnedRoom) {
      return reply.code(409).send({
        error: 'Hồ sơ đang được dùng trong phòng hoạt động. Hãy dừng trình duyệt trước khi đặt lại.',
      });
    }

    for (const r of ownedRooms) {
      const roomDir = path.join(paths.profilesDir, getRoomBrowserDiskKey(r.id));
      await fs.promises.rm(roomDir, { recursive: true, force: true });
      await fs.promises.mkdir(roomDir, { recursive: true });
    }

    const legacyDir = path.join(paths.profilesDir, profile.disk_key);
    if (fs.existsSync(legacyDir)) {
      await fs.promises.rm(legacyDir, { recursive: true, force: true });
    }

    return reply.send({
      ok: true,
      diskKey: profile.disk_key,
      profileBytes: 0,
      clearedRooms: ownedRooms.length,
    });
  });

  // Guest join via invite link / room code (room-scoped session cookie)
  fastify.post<{
    Params: { code: string };
    Body: { displayName?: unknown };
  }>('/api/rooms/:code/guest-join', async (req, reply) => {
    if (!checkAuthRate(`gjoin:${req.ip}`)) {
      return reply.code(429).send({ error: 'Thao tác quá nhanh, vui lòng thử lại sau ít phút.' });
    }
    if (req.body?.displayName !== undefined && typeof req.body.displayName !== 'string') {
      return reply.code(400).send({ error: 'Tên hiển thị không hợp lệ.' });
    }
    const code = req.params.code.trim().toUpperCase();
    const displayName = (req.body?.displayName ?? '').trim();

    if (displayName.length < 1 || displayName.length > 40) {
      return reply.code(400).send({ error: 'Vui lòng nhập tên hiển thị (1–40 ký tự).' });
    }

    const room = db
      .prepare(`SELECT id, code, name FROM rooms WHERE code = ?`)
      .get(code) as { id: string; code: string; name: string } | undefined;

    if (!room) {
      return reply.code(404).send({ error: 'Không tìm thấy phòng với mã mời này.' });
    }

    // If an already authenticated host joins someone else's room, attach as member without overwriting host session
    const existing = getSessionFromRequest(db, req);
    if (existing && existing.role === 'host' && existing.userId) {
      db.prepare(
        `INSERT OR IGNORE INTO room_members (room_id, member_key, user_id, display_name, role, can_draw, can_control, joined_at)
         VALUES (?, ?, ?, ?, 'guest', 0, 0, ?)`
      ).run(room.id, existing.memberKey, existing.userId, existing.displayName, Date.now());
      return reply.send({ session: existing, roomId: room.id, code: room.code });
    }

    const memberKey = `guest:${crypto.randomUUID()}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO room_members (room_id, member_key, user_id, display_name, role, can_draw, can_control, joined_at)
       VALUES (?, ?, NULL, ?, 'guest', 0, 0, ?)`
    ).run(room.id, memberKey, displayName, now);

    const { rawToken, session } = createSession(db, {
      role: 'guest',
      roomId: room.id,
      memberKey,
      displayName,
      ttlMs: config.guestSessionTtlMs,
    });

    setSessionCookie(reply, rawToken, config, config.guestSessionTtlMs);
    return reply.code(201).send({ session, roomId: room.id, code: room.code });
  });

  // Verify session endpoint (useful for client quick check)
  fastify.get('/api/auth/session-check', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;
    return reply.send({ ok: true, session });
  });
}
