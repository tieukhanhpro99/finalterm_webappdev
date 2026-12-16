import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  ClientToServerEvents,
  MediaAsset,
  ServerToClientEvents,
} from '@fauve/shared';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';
import { requireHostUser } from '../auth/guards.js';
import { convertDocumentToPageImages } from './documentConverter.js';
import { inspectFileMagicBytes } from './magicBytes.js';
import { QuotaManager } from './quota.js';

const TUS_VERSION = '1.0.0';
const uploadLocks = new Map<string, Promise<void>>();

async function withUploadLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
  const prev = uploadLocks.get(uploadId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  uploadLocks.set(uploadId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (uploadLocks.get(uploadId) === chained) {
      uploadLocks.delete(uploadId);
    }
  }
}

function parseTusMetadata(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const entry of header.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx === -1) {
      out[trimmed] = '';
    } else {
      const key = trimmed.slice(0, spaceIdx).trim();
      const b64 = trimmed.slice(spaceIdx + 1).trim();
      try {
        out[key] = Buffer.from(b64, 'base64').toString('utf8');
      } catch {
        out[key] = '';
      }
    }
  }
  return out;
}

function inferKindFromMetadata(filename: string, filetype: string): 'image' | 'mp4' | null {
  const lower = filename.toLowerCase();
  if (filetype === 'image/jpeg' || filetype === 'image/png' || /\.(jpe?g|png)$/.test(lower)) {
    return 'image';
  }
  if (filetype === 'video/mp4' || /\.mp4$/.test(lower)) {
    return 'mp4';
  }
  return null;
}

export function registerTusRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  paths: FauveStoragePaths,
  config: ServerConfig,
  quotaManager: QuotaManager,
  getIO: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null
): void {
  // Support raw binary chunks for tus PATCH requests (up to 4 MB per chunk)
  fastify.addContentTypeParser(
    'application/offset+octet-stream',
    { parseAs: 'buffer', bodyLimit: 4 * 1024 * 1024 + 65536 },
    (_req, body, done) => {
      done(null, body);
    }
  );

  fastify.options<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/tus',
    async (_req, reply) => {
      reply.header('Tus-Resumable', TUS_VERSION);
      reply.header('Tus-Version', TUS_VERSION);
      reply.header('Tus-Extension', 'creation,termination');
      reply.header('Tus-Max-Size', String(config.maxMp4Bytes));
      return reply.code(204).send();
    }
  );

  fastify.post<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/tus',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId } = req.params;

      const room = db
        .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
        .get(roomId) as { host_user_id: string } | undefined;
      if (!room) {
        return reply.code(404).send({ error: 'Phòng không tồn tại.' });
      }
      if (room.host_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Chỉ chủ phòng mới có thể tải tệp lên phòng.' });
      }

      const uploadLengthRaw = req.headers['upload-length'];
      const totalSize = Number(uploadLengthRaw);
      if (!Number.isInteger(totalSize) || totalSize <= 0) {
        return reply.code(400).send({ error: 'Upload-Length không hợp lệ.' });
      }

      const meta = parseTusMetadata(
        typeof req.headers['upload-metadata'] === 'string'
          ? req.headers['upload-metadata']
          : undefined
      );
      const filename = (meta.filename || 'upload.mp4').slice(0, 140);
      const filetype = meta.filetype || 'video/mp4';
      const hintedKind = inferKindFromMetadata(filename, filetype);

      if (!hintedKind) {
        return reply.code(400).send({
          error: 'Chỉ hỗ trợ JPEG, PNG và MP4 (H.264/AAC).',
        });
      }

      const maxAllowed = hintedKind === 'image' ? config.maxImageBytes : config.maxMp4Bytes;
      if (totalSize > maxAllowed) {
        return reply.code(413).send({
          error:
            hintedKind === 'image'
              ? `Ảnh vượt quá giới hạn ${Math.round(config.maxImageBytes / (1024 * 1024))} MB.`
              : `Video MP4 vượt quá giới hạn ${Math.round(config.maxMp4Bytes / (1024 * 1024))} MB.`,
        });
      }

      const usedBytes = quotaManager.getUsedBytes(db, session.userId);
      const inFlightBytes = quotaManager.getInFlightBytes(db, session.userId);
      if (usedBytes + inFlightBytes + totalSize > config.userQuotaBytes) {
        return reply.code(413).send({
          error: 'Dung lượng tài khoản không đủ (bao gồm cả tệp đang tải).',
        });
      }

      const uploadId = crypto.randomUUID();
      const tmpPath = path.join(paths.tmpUploadsDir, `${uploadId}.part`);
      fs.writeFileSync(tmpPath, Buffer.alloc(0));

      const now = Date.now();
      try {
        db.prepare(
          `INSERT INTO tus_uploads (id, room_id, owner_user_id, filename, mime_type, total_size, uploaded_offset, tmp_path, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
        ).run(uploadId, roomId, session.userId, filename, filetype, totalSize, tmpPath, now, now);
      } catch (err) {
        fs.rmSync(tmpPath, { force: true });
        throw err;
      }

      reply.header('Tus-Resumable', TUS_VERSION);
      reply.header('Location', `/api/rooms/${roomId}/tus/${uploadId}`);
      reply.header('Upload-Offset', '0');
      return reply.code(201).send({ uploadId, uploadOffset: 0, totalSize });
    }
  );

  fastify.head<{ Params: { roomId: string; uploadId: string } }>(
    '/api/rooms/:roomId/tus/:uploadId',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId, uploadId } = req.params;

      return withUploadLock(uploadId, async () => {
        const row = db
          .prepare(
            `SELECT id, owner_user_id, total_size, uploaded_offset, tmp_path
             FROM tus_uploads WHERE id = ? AND room_id = ?`
          )
          .get(uploadId, roomId) as
          | {
              id: string;
              owner_user_id: string;
              total_size: number;
              uploaded_offset: number;
              tmp_path: string;
            }
          | undefined;

        if (!row || row.owner_user_id !== session.userId) {
          return reply.code(404).send();
        }

        let diskOffset = row.uploaded_offset;
        if (fs.existsSync(row.tmp_path)) {
          diskOffset = Math.min(row.uploaded_offset, fs.statSync(row.tmp_path).size);
          if (diskOffset < row.uploaded_offset) {
            db.prepare(`UPDATE tus_uploads SET uploaded_offset = ?, updated_at = ? WHERE id = ?`).run(
              diskOffset,
              Date.now(),
              uploadId
            );
          }
        } else {
          return reply.code(404).send();
        }

        reply.header('Tus-Resumable', TUS_VERSION);
        reply.header('Upload-Offset', String(diskOffset));
        reply.header('Upload-Length', String(row.total_size));
        reply.header('Cache-Control', 'no-store');
        return reply.code(200).send();
      });
    }
  );

  fastify.patch<{ Params: { roomId: string; uploadId: string } }>(
    '/api/rooms/:roomId/tus/:uploadId',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId, uploadId } = req.params;

      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.startsWith('application/offset+octet-stream')) {
        return reply.code(415).send({ error: 'Content-Type phải là application/offset+octet-stream.' });
      }

      return withUploadLock(uploadId, async () => {
        const row = db
          .prepare(
            `SELECT id, room_id, owner_user_id, filename, mime_type, total_size, uploaded_offset, tmp_path
             FROM tus_uploads WHERE id = ? AND room_id = ?`
          )
          .get(uploadId, roomId) as
          | {
              id: string;
              room_id: string;
              owner_user_id: string;
              filename: string;
              mime_type: string;
              total_size: number;
              uploaded_offset: number;
              tmp_path: string;
            }
          | undefined;

        if (!row || row.owner_user_id !== session.userId) {
          return reply.code(404).send({ error: 'Không tìm thấy phiên upload tus.' });
        }

        const clientOffset = Number(req.headers['upload-offset']);
        if (!Number.isInteger(clientOffset) || clientOffset !== row.uploaded_offset) {
          reply.header('Tus-Resumable', TUS_VERSION);
          reply.header('Upload-Offset', String(row.uploaded_offset));
          return reply.code(409).send({ error: 'Upload-Offset không khớp.' });
        }

        const chunk = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (row.uploaded_offset + chunk.length > row.total_size) {
          return reply.code(413).send({ error: 'Dữ liệu gửi vượt quá Upload-Length đã khai báo.' });
        }

        let fh: fs.promises.FileHandle;
        try {
          fh = await fs.promises.open(row.tmp_path, 'r+');
        } catch {
          return reply.code(404).send({ error: 'Tệp tạm upload không còn tồn tại.' });
        }
        try {
          await fh.write(chunk, 0, chunk.length, row.uploaded_offset);
        } finally {
          await fh.close();
        }

        const nextOffset = row.uploaded_offset + chunk.length;
        const now = Date.now();

        if (nextOffset < row.total_size) {
          db.prepare(`UPDATE tus_uploads SET uploaded_offset = ?, updated_at = ? WHERE id = ?`).run(
            nextOffset,
            now,
            uploadId
          );
          reply.header('Tus-Resumable', TUS_VERSION);
          reply.header('Upload-Offset', String(nextOffset));
          return reply.code(204).send();
        }

        // Completed: validate magic bytes & per-type limits before promoting to ready
        const detected = await inspectFileMagicBytes(row.tmp_path, row.filename);
        if (!detected) {
          fs.rmSync(row.tmp_path, { force: true });
          db.prepare(`DELETE FROM tus_uploads WHERE id = ?`).run(uploadId);
          return reply.code(400).send({
            error:
              'Định dạng tệp thực tế không hợp lệ. Chỉ hỗ trợ ảnh JPEG/PNG hoặc video MP4 (H.264/AAC).',
          });
        }

        const actualMax =
          detected.kind === 'image'
            ? config.maxImageBytes
            : detected.kind === 'document'
              ? config.maxDocumentBytes
              : config.maxMp4Bytes;
        if (row.total_size > actualMax) {
          fs.rmSync(row.tmp_path, { force: true });
          db.prepare(`DELETE FROM tus_uploads WHERE id = ?`).run(uploadId);
          return reply.code(413).send({
            error: `Tệp vượt quá giới hạn ${Math.round(actualMax / (1024 * 1024))} MB cho loại tệp này.`,
          });
        }

        const mediaId = crypto.randomUUID();
        const storageKey = `${mediaId}.${detected.ext}`;
        const readyPath = path.join(paths.readyUploadsDir, storageKey);
        fs.renameSync(row.tmp_path, readyPath);
        db.prepare(`DELETE FROM tus_uploads WHERE id = ?`).run(uploadId);

        let pageCount: number | null = null;
        let docPagesBytes = 0;
        let docPagesDir: string | null = null;
        if (detected.kind === 'document') {
          docPagesDir = path.join(paths.docsDir, `doc_${mediaId}`);
          try {
            const converted = await convertDocumentToPageImages({
              inputPath: readyPath,
              ext: detected.ext,
              outDir: docPagesDir,
              maxPages: config.maxDocumentPages,
            });
            pageCount = converted.pageCount;
            try {
              for (const f of fs.readdirSync(docPagesDir)) {
                docPagesBytes += fs.statSync(path.join(docPagesDir, f)).size;
              }
            } catch {
              // ignore stat error
            }
          } catch (convErr: unknown) {
            fs.rmSync(readyPath, { force: true });
            fs.rmSync(docPagesDir, { recursive: true, force: true });
            const msg = convErr instanceof Error ? convErr.message : 'Lỗi chuyển đổi tài liệu.';
            return reply.code(422).send({ error: msg });
          }
        }

        const storedSizeBytes = row.total_size + docPagesBytes;
        try {
          db.prepare(
            `INSERT INTO media_assets (id, room_id, owner_user_id, original_name, kind, mime_type, storage_key, size_bytes, status, width, height, duration_sec, page_count, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', NULL, NULL, NULL, ?, ?)`
          ).run(
            mediaId,
            roomId,
            session.userId,
            row.filename,
            detected.kind,
            detected.mimeType,
            storageKey,
            storedSizeBytes,
            pageCount,
            now
          );
        } catch (dbErr) {
          fs.rmSync(readyPath, { force: true });
          if (docPagesDir) {
            fs.rmSync(docPagesDir, { recursive: true, force: true });
          }
          throw dbErr;
        }

        const asset: MediaAsset = {
          id: mediaId,
          roomId,
          ownerUserId: session.userId,
          originalName: row.filename,
          kind: detected.kind,
          mimeType: detected.mimeType,
          sizeBytes: storedSizeBytes,
          status: 'ready',
          width: null,
          height: null,
          durationSec: null,
          pageCount,
          createdAt: now,
        };

        getIO()?.to(roomId).emit('media:added', asset);

        reply.header('Tus-Resumable', TUS_VERSION);
        reply.header('Upload-Offset', String(nextOffset));
        reply.header('X-Media-Id', mediaId);
        return reply.code(204).send();
      });
    }
  );

  fastify.delete<{ Params: { roomId: string; uploadId: string } }>(
    '/api/rooms/:roomId/tus/:uploadId',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId, uploadId } = req.params;

      return withUploadLock(uploadId, async () => {
        const row = db
          .prepare(`SELECT owner_user_id, tmp_path FROM tus_uploads WHERE id = ? AND room_id = ?`)
          .get(uploadId, roomId) as { owner_user_id: string; tmp_path: string } | undefined;

        if (!row || row.owner_user_id !== session.userId) {
          return reply.code(404).send();
        }

        fs.rmSync(row.tmp_path, { force: true });
        db.prepare(`DELETE FROM tus_uploads WHERE id = ?`).run(uploadId);

        reply.header('Tus-Resumable', TUS_VERSION);
        return reply.code(204).send();
      });
    }
  );
}
