import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  AnnotationCategory,
  AnnotationReply,
  ClientToServerEvents,
  SavedAnnotation,
  ServerToClientEvents,
  Stroke,
} from '@fauve/shared';
import type { FauveStoragePaths } from '../../db.js';
import {
  assertRoomAccess,
  getMemberPermissions,
  requireSession,
} from '../auth/guards.js';
import { getAnnotationById, getRoomAnnotations } from '../rooms/roomState.js';

const VALID_CATEGORIES = new Set<AnnotationCategory>([
  'question',
  'feedback',
  'issue',
  'highlight',
]);

function normalizeCategory(input: unknown): AnnotationCategory {
  if (typeof input === 'string' && VALID_CATEGORIES.has(input as AnnotationCategory)) {
    return input as AnnotationCategory;
  }
  return 'feedback';
}

function isValidPreviewMagic(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

function sanitizeStrokes(
  input: unknown,
  authorKey: string,
  authorName: string
): Stroke[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > 200) {
    return null;
  }
  const clean: Stroke[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') return null;
    const raw = item as Partial<Stroke>;
    if (
      raw.tool !== 'pen' &&
      raw.tool !== 'highlighter' &&
      raw.tool !== 'arrow' &&
      raw.tool !== 'rect'
    ) {
      return null;
    }
    if (typeof raw.color !== 'string' || raw.color.length > 32) return null;
    if (typeof raw.width !== 'number' || !Number.isFinite(raw.width) || raw.width <= 0 || raw.width > 64) {
      return null;
    }
    if (!Array.isArray(raw.points) || raw.points.length === 0 || raw.points.length > 5000) {
      return null;
    }
    const pts: Array<{ x: number; y: number }> = [];
    for (const pt of raw.points) {
      if (!pt || typeof pt !== 'object') return null;
      const x = Number((pt as { x?: unknown }).x);
      const y = Number((pt as { y?: unknown }).y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      pts.push({
        x: Math.min(1, Math.max(0, x)),
        y: Math.min(1, Math.max(0, y)),
      });
    }
    clean.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : crypto.randomUUID(),
      tool: raw.tool,
      color: raw.color,
      width: raw.width,
      points: pts,
      authorKey,
      authorName,
    });
  }
  return clean;
}

export function registerAnnotationRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  paths: FauveStoragePaths,
  getIO: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null
): void {
  fastify.get<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/annotations',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;
      const { roomId } = req.params;
      if (!assertRoomAccess(db, session, roomId, reply)) return;

      const annotations = getRoomAnnotations(db, roomId);
      return reply.send({ annotations });
    }
  );

  fastify.post<{
    Params: { roomId: string };
    Body: {
      mediaId?: string | null;
      strokes?: unknown;
      category?: string;
      message?: string;
      timestampSec?: number | null;
      previewDataUrl?: string | null;
    };
  }>('/api/rooms/:roomId/annotations', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;
    const { roomId } = req.params;
    if (!assertRoomAccess(db, session, roomId, reply)) return;

    const perms = getMemberPermissions(db, roomId, session);
    if (!perms.canDraw) {
      return reply.code(403).send({ error: 'Bạn chưa được cấp quyền vẽ / lưu ghi chú.' });
    }

    const strokes = sanitizeStrokes(req.body?.strokes, session.memberKey, session.displayName);
    if (!strokes) {
      return reply.code(400).send({ error: 'Cần có ít nhất 1 nét vẽ hợp lệ để lưu ghi chú.' });
    }

    if (req.body?.message !== undefined && typeof req.body.message !== 'string') {
      return reply.code(400).send({ error: 'Nội dung ghi chú không hợp lệ.' });
    }
    const message = (req.body?.message ?? '').trim().slice(0, 500);
    if (!message) {
      return reply.code(400).send({ error: 'Vui lòng nhập lời nhắn cho ghi chú.' });
    }

    const category = normalizeCategory(req.body?.category);
    const rawMediaId = req.body?.mediaId;
    if (rawMediaId !== undefined && rawMediaId !== null && typeof rawMediaId !== 'string') {
      return reply.code(400).send({ error: 'Mã media không hợp lệ.' });
    }
    const mediaId = rawMediaId ?? null;
    if (mediaId) {
      const asset = db
        .prepare(`SELECT id FROM media_assets WHERE id = ? AND room_id = ?`)
        .get(mediaId, roomId);
      if (!asset) {
        return reply.code(404).send({ error: 'Tệp media gắn với ghi chú không thuộc phòng này.' });
      }
    }

    const timestampSec =
      typeof req.body?.timestampSec === 'number' && Number.isFinite(req.body.timestampSec)
        ? Math.max(0, req.body.timestampSec)
        : null;

    const annId = crypto.randomUUID();
    let previewKey: string | null = null;
    let previewPath: string | null = null;

    if (typeof req.body?.previewDataUrl === 'string') {
      const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(
        req.body.previewDataUrl
      );
      if (match) {
        const buf = Buffer.from(match[2], 'base64');
        if (buf.length > 0 && buf.length <= 250 * 1024 && isValidPreviewMagic(buf)) {
          previewKey = `${annId}.${match[1] === 'png' ? 'png' : match[1] === 'webp' ? 'webp' : 'jpg'}`;
          previewPath = path.join(paths.previewsDir, previewKey);
          fs.writeFileSync(previewPath, buf);
        }
      }
    }

    const now = Date.now();
    try {
      db.prepare(
        `INSERT INTO annotations (id, room_id, media_id, author_key, author_name, strokes_json, category, message, timestamp_sec, preview_key, resolved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(
        annId,
        roomId,
        mediaId,
        session.memberKey,
        session.displayName,
        JSON.stringify(strokes),
        category,
        message,
        timestampSec,
        previewKey,
        now
      );
    } catch (err) {
      if (previewPath) fs.rmSync(previewPath, { force: true });
      throw err;
    }

    const annotation: SavedAnnotation = {
      id: annId,
      roomId,
      mediaId,
      authorKey: session.memberKey,
      authorName: session.displayName,
      strokes,
      category,
      message,
      timestampSec,
      previewUrl: previewKey ? `/api/annotations/${annId}/preview` : null,
      resolved: false,
      replies: [],
      createdAt: now,
    };

    getIO()?.to(roomId).emit('annotation:created', annotation);
    return reply.code(201).send({ annotation });
  });

  fastify.patch<{
    Params: { roomId: string; annotationId: string };
    Body: { resolved?: boolean; category?: string; message?: string };
  }>('/api/rooms/:roomId/annotations/:annotationId', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;
    const { roomId, annotationId } = req.params;
    if (!assertRoomAccess(db, session, roomId, reply)) return;

    const existing = db
      .prepare(`SELECT author_key, category, message, resolved FROM annotations WHERE id = ? AND room_id = ?`)
      .get(annotationId, roomId) as
      | { author_key: string; category: string; message: string; resolved: number }
      | undefined;

    if (!existing) {
      return reply.code(404).send({ error: 'Không tìm thấy ghi chú.' });
    }

    const perms = getMemberPermissions(db, roomId, session);
    if (!perms.isHost && existing.author_key !== session.memberKey) {
      return reply.code(403).send({ error: 'Bạn không có quyền cập nhật ghi chú này.' });
    }

    const nextResolved =
      typeof req.body?.resolved === 'boolean' ? (req.body.resolved ? 1 : 0) : existing.resolved;
    const nextCategory =
      typeof req.body?.category === 'string' &&
      VALID_CATEGORIES.has(req.body.category as AnnotationCategory)
        ? req.body.category
        : existing.category;
    const nextMessage =
      typeof req.body?.message === 'string' && req.body.message.trim().length > 0
        ? req.body.message.trim().slice(0, 500)
        : existing.message;

    db.prepare(
      `UPDATE annotations SET resolved = ?, category = ?, message = ? WHERE id = ? AND room_id = ?`
    ).run(nextResolved, nextCategory, nextMessage, annotationId, roomId);

    const updated = getAnnotationById(db, roomId, annotationId);
    if (updated) {
      getIO()?.to(roomId).emit('annotation:updated', updated);
    }
    return reply.send({ annotation: updated });
  });

  fastify.post<{
    Params: { roomId: string; annotationId: string };
    Body: { message?: string };
  }>('/api/rooms/:roomId/annotations/:annotationId/replies', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;
    const { roomId, annotationId } = req.params;
    if (!assertRoomAccess(db, session, roomId, reply)) return;

    const existingReplyAnn = db
      .prepare(`SELECT id FROM annotations WHERE id = ? AND room_id = ?`)
      .get(annotationId, roomId);
    if (!existingReplyAnn) {
      return reply.code(404).send({ error: 'Không tìm thấy ghi chú.' });
    }

    if (req.body?.message !== undefined && typeof req.body.message !== 'string') {
      return reply.code(400).send({ error: 'Nội dung phản hồi không hợp lệ.' });
    }
    const message = (req.body?.message ?? '').trim().slice(0, 500);
    if (!message) {
      return reply.code(400).send({ error: 'Vui lòng nhập nội dung phản hồi.' });
    }

    const replyId = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      `INSERT INTO annotation_replies (id, annotation_id, room_id, author_key, author_name, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(replyId, annotationId, roomId, session.memberKey, session.displayName, message, now);

    const replyObj: AnnotationReply = {
      id: replyId,
      annotationId,
      authorKey: session.memberKey,
      authorName: session.displayName,
      message,
      createdAt: now,
    };

    getIO()?.to(roomId).emit('annotation:replied', { annotationId, reply: replyObj });
    return reply.code(201).send({ reply: replyObj });
  });

  fastify.get<{ Params: { annotationId: string } }>(
    '/api/annotations/:annotationId/preview',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;

      const row = db
        .prepare(`SELECT room_id, preview_key FROM annotations WHERE id = ?`)
        .get(req.params.annotationId) as
        | { room_id: string; preview_key: string | null }
        | undefined;

      if (!row || !row.preview_key) {
        return reply.code(404).send({ error: 'Không tìm thấy ảnh xem trước.' });
      }
      if (!assertRoomAccess(db, session, row.room_id, reply)) return;

      const filePath = path.join(paths.previewsDir, row.preview_key);
      if (!fs.existsSync(filePath)) {
        return reply.code(404).send({ error: 'Ảnh xem trước không tồn tại.' });
      }

      reply.header(
        'Content-Type',
        row.preview_key.endsWith('.png')
          ? 'image/png'
          : row.preview_key.endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg'
      );
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'private, max-age=86400');
      return reply.send(fs.createReadStream(filePath));
    }
  );

  fastify.delete<{ Params: { roomId: string; annotationId: string } }>(
    '/api/rooms/:roomId/annotations/:annotationId',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;
      const { roomId, annotationId } = req.params;
      if (!assertRoomAccess(db, session, roomId, reply)) return;

      const row = db
        .prepare(`SELECT author_key, preview_key FROM annotations WHERE id = ? AND room_id = ?`)
        .get(annotationId, roomId) as
        | { author_key: string; preview_key: string | null }
        | undefined;

      if (!row) {
        return reply.code(404).send({ error: 'Không tìm thấy ghi chú.' });
      }

      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.isHost && row.author_key !== session.memberKey) {
        return reply.code(403).send({ error: 'Bạn không có quyền xóa ghi chú này.' });
      }

      db.prepare(`DELETE FROM annotations WHERE id = ?`).run(annotationId);
      if (row.preview_key) {
        fs.rmSync(path.join(paths.previewsDir, row.preview_key), { force: true });
      }

      getIO()?.to(roomId).emit('annotation:deleted', { annotationId });
      return reply.send({ ok: true });
    }
  );
}
