import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyReply } from 'fastify';
import type { Role, SessionInfo } from '@fauve/shared';
import type { ServerConfig } from '../../config.js';

export const SESSION_COOKIE_NAME = 'fauve_sid';

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export interface CreateSessionInput {
  role: Role;
  userId?: string;
  username?: string;
  email?: string | null;
  roomId?: string;
  memberKey: string;
  displayName: string;
  ttlMs: number;
}

export function createSession(
  db: DatabaseSync,
  input: CreateSessionInput
): { rawToken: string; session: SessionInfo } {
  const sessionId = crypto.randomUUID();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();
  const expiresAt = now + input.ttlMs;

  db.prepare(
    `INSERT INTO sessions (id, token_hash, role, user_id, room_id, member_key, display_name, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`
  ).run(
    sessionId,
    tokenHash,
    input.role,
    input.userId ?? null,
    input.roomId ?? null,
    input.memberKey,
    input.displayName,
    expiresAt,
    now
  );

  return {
    rawToken,
    session: {
      sessionId,
      role: input.role,
      displayName: input.displayName,
      userId: input.userId,
      username: input.username,
      email: input.email ?? null,
      roomId: input.roomId,
      memberKey: input.memberKey,
    },
  };
}

export function getSessionByRawToken(
  db: DatabaseSync,
  rawToken: string | undefined
): SessionInfo | null {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const now = Date.now();

  const row = db
    .prepare(
      `SELECT s.id, s.role, s.user_id, s.room_id, s.member_key, s.display_name, s.expires_at, s.revoked_at,
              u.username, u.email
       FROM sessions s
       LEFT JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        id: string;
        role: Role;
        user_id: string | null;
        room_id: string | null;
        member_key: string;
        display_name: string;
        expires_at: number;
        revoked_at: number | null;
        username: string | null;
        email: string | null;
      }
    | undefined;

  if (!row) return null;
  if (row.revoked_at !== null) return null;
  if (row.expires_at <= now) return null;

  return {
    sessionId: row.id,
    role: row.role,
    displayName: row.display_name,
    userId: row.user_id ?? undefined,
    username: row.username ?? undefined,
    email: row.email ?? null,
    roomId: row.room_id ?? undefined,
    memberKey: row.member_key,
  };
}

export function revokeSession(db: DatabaseSync, sessionId: string): void {
  db.prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ?`).run(Date.now(), sessionId);
}

export function isSessionActive(db: DatabaseSync, sessionId: string): boolean {
  const row = db
    .prepare(`SELECT revoked_at, expires_at FROM sessions WHERE id = ?`)
    .get(sessionId) as { revoked_at: number | null; expires_at: number } | undefined;
  if (!row) return false;
  if (row.revoked_at !== null) return false;
  return row.expires_at > Date.now();
}

export function setSessionCookie(
  reply: FastifyReply,
  rawToken: string,
  config: ServerConfig,
  maxAgeMs: number
): void {
  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: Math.floor(maxAgeMs / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply, config: ServerConfig): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
  });
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
