import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  ClientToServerEvents,
  MediaAsset,
  MediaKind,
  QuotaInfo,
  ServerToClientEvents,
} from '@fauve/shared';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';
import {
  assertRoomAccess,
  requireHostUser,
  requireSession,
} from '../auth/guards.js';
import { convertDocumentToPageImages } from './documentConverter.js';
import { inspectFileMagicBytes } from './magicBytes.js';
import { QuotaManager } from './quota.js';
import type { RoomRuntimeCoordinator } from '../rooms/roomState.js';

const DOCUMENT_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
]);

function inferKindFromHint(filename: string, mimetype: string): MediaKind | null {
  const lower = filename.toLowerCase();
  if (mimetype === 'image/jpeg' || mimetype === 'image/png' || /\.(jpe?g|png)$/.test(lower)) {
    return 'image';
  }
  if (mimetype === 'video/mp4' || /\.mp4$/.test(lower)) {
    return 'mp4';
  }
  if (DOCUMENT_MIMES.has(mimetype) || /\.(pdf|pptx?|docx?|xlsx?)$/.test(lower)) {
    return 'document';
  }
  return null;
}

function getLimitForKind(config: ServerConfig, kind: MediaKind | null): number {
  if (kind === 'image') return config.maxImageBytes;
  if (kind === 'document') return config.maxDocumentBytes;
  return config.maxMp4Bytes;
}

export function registerMediaRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  paths: FauveStoragePaths,
  config: ServerConfig,
  quotaManager: QuotaManager,
  getIO: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null,
  coordinator?: RoomRuntimeCoordinator
): void {
  fastify.get<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/quota',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;
      const { roomId } = req.params;
      if (!assertRoomAccess(db, session, roomId, reply)) return;

      const room = db
        .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
        .get(roomId) as { host_user_id: string } | undefined;
      if (!room) {
        return reply.code(404).send({ error: 'Phòng không tồn tại.' });
      }

      const info: QuotaInfo = {
        usedBytes: quotaManager.getUsedBytes(db, room.host_user_id),
        inFlightBytes: quotaManager.getInFlightBytes(db, room.host_user_id),
        quotaBytes: config.userQuotaBytes,
        maxImageBytes: config.maxImageBytes,
        maxMp4Bytes: config.maxMp4Bytes,
        maxDocumentBytes: config.maxDocumentBytes,
      };
      return reply.send({ quota: info });
    }
  );

  fastify.post<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/media',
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

      const maxOverall = Math.max(
        config.maxMp4Bytes,
        config.maxDocumentBytes,
        config.maxImageBytes
      );
      const contentLength = Number(req.headers['content-length'] ?? 0);
      if (contentLength > maxOverall + 1024 * 1024) {
        return reply.code(413).send({
          error: `Tệp vượt quá giới hạn tối đa (${Math.round(maxOverall / (1024 * 1024))} MB).`,
        });
      }

      let part;
      try {
        part = await req.file({ limits: { fileSize: maxOverall } });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('file too large') || (err as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
          return reply.code(413).send({
            error: `Tệp vượt quá giới hạn kích thước cho phép.`,
          });
        }
        return reply.code(400).send({ error: 'Yêu cầu tải tệp không hợp lệ.' });
      }

      if (!part) {
        return reply.code(400).send({ error: 'Không tìm thấy tệp trong dữ liệu gửi lên.' });
      }

      const hintedKind = inferKindFromHint(part.filename, part.mimetype);
      const maxAllowed = getLimitForKind(config, hintedKind);

      const rawXFileSize = Number(req.headers['x-file-size']);
      const hasValidXFileSize = Number.isFinite(rawXFileSize) && rawXFileSize > 0;
      const declaredSize = hasValidXFileSize
        ? rawXFileSize
        : Math.max(0, contentLength - 1024);
      const effectiveDeclared = Math.max(
        declaredSize,
        contentLength > 4096 ? contentLength - 4096 : 0
      );

      if (
        (hintedKind === 'image' &&
          (hasValidXFileSize
            ? declaredSize > config.maxImageBytes
            : contentLength > config.maxImageBytes + 128 * 1024)) ||
        (hintedKind === 'document' &&
          (hasValidXFileSize
            ? declaredSize > config.maxDocumentBytes
            : contentLength > config.maxDocumentBytes + 128 * 1024))
      ) {
        part.file.resume();
        return reply.code(413).send({
          error:
            hintedKind === 'image'
              ? `Ảnh vượt quá giới hạn ${Math.round(config.maxImageBytes / (1024 * 1024))} MB.`
              : `Tài liệu vượt quá giới hạn ${Math.round(config.maxDocumentBytes / (1024 * 1024))} MB.`,
        });
      }

      let reserveAmount = effectiveDeclared > 0 ? Math.min(effectiveDeclared, maxAllowed) : maxAllowed;
      const reserved = quotaManager.tryReserve(
        db,
        session.userId,
        reserveAmount,
        config.userQuotaBytes
      );
      if (!reserved.ok) {
        part.file.resume();
        const quotaGb = (config.userQuotaBytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '');
        return reply.code(413).send({
          error: `Dung lượng tài khoản đã đạt hạn mức ${quotaGb} GB (bao gồm cả tệp đang tải).`,
        });
      }

      const mediaId = crypto.randomUUID();
      const tmpPath = path.join(paths.tmpUploadsDir, `${mediaId}.tmp`);
      let readyPath: string | null = null;
      let docPagesDir: string | null = null;
      let totalBytes = 0;
      let limitExceeded = false;

      try {
        await new Promise<void>((resolve, reject) => {
          const out = fs.createWriteStream(tmpPath);
          let settled = false;

          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            out.destroy();
            reject(err);
          };

          part.file.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxAllowed) {
              limitExceeded = true;
              part.file.destroy(new Error('LIMIT_EXCEEDED'));
            }
          });

          part.file.on('limit', () => {
            limitExceeded = true;
            fail(new Error('LIMIT_EXCEEDED'));
          });

          part.file.on('error', fail);
          part.file.on('aborted', () => fail(new Error('UPLOAD_ABORTED')));
          out.on('error', fail);
          out.on('finish', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });

          part.file.pipe(out);
        });

        if (limitExceeded || part.file.truncated || totalBytes > maxAllowed) {
          fs.rmSync(tmpPath, { force: true });
          return reply.code(413).send({
            error:
              hintedKind === 'image'
                ? `Ảnh vượt quá giới hạn ${Math.round(config.maxImageBytes / (1024 * 1024))} MB.`
                : hintedKind === 'document'
                  ? `Tài liệu vượt quá giới hạn ${Math.round(config.maxDocumentBytes / (1024 * 1024))} MB.`
                  : `Video MP4 vượt quá giới hạn ${Math.round(config.maxMp4Bytes / (1024 * 1024))} MB.`,
          });
        }

        if (totalBytes === 0) {
          fs.rmSync(tmpPath, { force: true });
          return reply.code(400).send({ error: 'Tệp rỗng không hợp lệ.' });
        }

        const detected = await inspectFileMagicBytes(tmpPath, part.filename);
        if (!detected) {
          fs.rmSync(tmpPath, { force: true });
          return reply.code(400).send({
            error:
              'Định dạng tệp thực tế không hợp lệ. Hỗ trợ ảnh JPEG/PNG, video MP4 (H.264/AAC), và tài liệu PDF/PowerPoint/Word/Excel.',
          });
        }

        const actualMax = getLimitForKind(config, detected.kind);
        if (totalBytes > actualMax) {
          fs.rmSync(tmpPath, { force: true });
          return reply.code(413).send({
            error: `Tệp vượt quá giới hạn ${Math.round(actualMax / (1024 * 1024))} MB.`,
          });
        }

        // Update in-flight reservation to exact streamed size and verify quota
        quotaManager.adjustReservation(session.userId, reserveAmount, totalBytes);
        reserveAmount = totalBytes;
        const usedNow = quotaManager.getUsedBytes(db, session.userId);
        const otherInFlight = Math.max(
          0,
          quotaManager.getInFlightBytes(db, session.userId) - reserveAmount
        );
        if (usedNow + otherInFlight + totalBytes > config.userQuotaBytes) {
          fs.rmSync(tmpPath, { force: true });
          const quotaGb = (config.userQuotaBytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '');
          return reply.code(413).send({ error: `Dung lượng tài khoản vượt quá ${quotaGb} GB.` });
        }

        let pageCount: number | null = null;
        let docPagesBytes = 0;
        const storageKey = `${mediaId}.${detected.ext}`;
        readyPath = path.join(paths.readyUploadsDir, storageKey);
        fs.renameSync(tmpPath, readyPath);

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
            readyPath = null;
            fs.rmSync(docPagesDir, { recursive: true, force: true });
            const msg = convErr instanceof Error ? convErr.message : 'Lỗi chuyển đổi tài liệu.';
            return reply.code(422).send({ error: msg });
          }
        }

        const storedSizeBytes = totalBytes + docPagesBytes;
        const finalUsedNow = quotaManager.getUsedBytes(db, session.userId);
        const finalOtherInFlight = Math.max(
          0,
          quotaManager.getInFlightBytes(db, session.userId) - reserveAmount
        );
        if (finalUsedNow + finalOtherInFlight + storedSizeBytes > config.userQuotaBytes) {
          fs.rmSync(readyPath, { force: true });
          readyPath = null;
          if (docPagesDir) {
            fs.rmSync(docPagesDir, { recursive: true, force: true });
          }
          const quotaGb = (config.userQuotaBytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '');
          return reply.code(413).send({ error: `Dung lượng tài khoản vượt quá ${quotaGb} GB.` });
        }

        const now = Date.now();
        const safeName = (part.filename || `media.${detected.ext}`).slice(0, 140);

        db.prepare(
          `INSERT INTO media_assets (id, room_id, owner_user_id, original_name, kind, mime_type, storage_key, size_bytes, status, width, height, duration_sec, page_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', NULL, NULL, NULL, ?, ?)`
        ).run(
          mediaId,
          roomId,
          session.userId,
          safeName,
          detected.kind,
          detected.mimeType,
          storageKey,
          storedSizeBytes,
          pageCount,
          now
        );

        const asset: MediaAsset = {
          id: mediaId,
          roomId,
          ownerUserId: session.userId,
          originalName: safeName,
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
        return reply.code(201).send({ asset });
      } catch (err: unknown) {
        fs.rmSync(tmpPath, { force: true });
        if (readyPath) {
          fs.rmSync(readyPath, { force: true });
        }
        if (docPagesDir) {
          fs.rmSync(docPagesDir, { recursive: true, force: true });
        }
        if (limitExceeded) {
          return reply.code(413).send({ error: 'Tệp vượt quá giới hạn kích thước cho phép.' });
        }
        const msg = err instanceof Error ? err.message : 'Lỗi tải tệp.';
        if (msg === 'UPLOAD_ABORTED') {
          return reply.code(499).send({ error: 'Đã hủy tải tệp.' });
        }
        return reply.code(500).send({ error: 'Không thể lưu tệp lên máy chủ.' });
      } finally {
        quotaManager.release(session.userId, reserveAmount);
      }
    }
  );

  // Serve image or MP4 with strict auth + HTTP Range 206 support
  fastify.get<{ Params: { mediaId: string } }>(
    '/api/media/:mediaId/file',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;

      const asset = db
        .prepare(
          `SELECT id, room_id, kind, mime_type, storage_key, size_bytes, status
           FROM media_assets WHERE id = ?`
        )
        .get(req.params.mediaId) as
        | {
            id: string;
            room_id: string;
            kind: string;
            mime_type: string;
            storage_key: string;
            size_bytes: number;
            status: string;
          }
        | undefined;

      if (!asset || asset.status !== 'ready') {
        return reply.code(404).send({ error: 'Không tìm thấy tệp media.' });
      }

      if (!assertRoomAccess(db, session, asset.room_id, reply)) return;

      const filePath = path.join(paths.readyUploadsDir, asset.storage_key);
      if (!fs.existsSync(filePath)) {
        return reply.code(404).send({ error: 'Tệp vật lý không tồn tại trên đĩa.' });
      }

      const stat = fs.statSync(filePath);
      const total = stat.size;
      const rangeHeader = req.headers.range;

      reply.header('Accept-Ranges', 'bytes');
      reply.header('Cache-Control', 'private, no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Type', asset.mime_type);
      if (asset.kind === 'document') {
        reply.header('Content-Disposition', 'attachment');
        reply.header('Content-Security-Policy', 'sandbox');
      }

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match || (!match[1] && !match[2])) {
          reply.header('Content-Range', `bytes */${total}`);
          return reply.code(416).send();
        }

        const startStr = match[1];
        const endStr = match[2];
        let start = startStr ? Number.parseInt(startStr, 10) : 0;
        let end = endStr ? Number.parseInt(endStr, 10) : total - 1;

        if (!startStr && endStr) {
          // suffix-byte-range-spec: bytes=-N
          const suffixLen = Number.parseInt(endStr, 10);
          start = Math.max(0, total - suffixLen);
          end = total - 1;
        }

        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || end < start) {
          reply.header('Content-Range', `bytes */${total}`);
          return reply.code(416).send();
        }

        end = Math.min(end, total - 1);
        const chunkSize = end - start + 1;

        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${total}`);
        reply.header('Content-Length', chunkSize);
        return reply.send(fs.createReadStream(filePath, { start, end }));
      }

      reply.header('Content-Length', total);
      return reply.send(fs.createReadStream(filePath));
    }
  );

  // Serve rendered PNG page images for uploaded documents (PowerPoint / Word / Excel / PDF)
  fastify.get<{ Params: { mediaId: string; pageNum: string } }>(
    '/api/media/:mediaId/pages/:pageNum',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;

      const asset = db
        .prepare(
          `SELECT id, room_id, kind, status, page_count
           FROM media_assets WHERE id = ?`
        )
        .get(req.params.mediaId) as
        | {
            id: string;
            room_id: string;
            kind: string;
            status: string;
            page_count: number | null;
          }
        | undefined;

      if (!asset || asset.status !== 'ready' || asset.kind !== 'document') {
        return reply.code(404).send({ error: 'Không tìm thấy tài liệu.' });
      }

      if (!assertRoomAccess(db, session, asset.room_id, reply)) return;

      const page = Number.parseInt(req.params.pageNum, 10);
      const totalPages = asset.page_count ?? 0;
      if (!Number.isFinite(page) || page < 1 || page > totalPages) {
        return reply.code(404).send({ error: 'Số trang tài liệu không hợp lệ.' });
      }

      const pagePath = path.join(paths.docsDir, `doc_${asset.id}`, `${page}.png`);
      if (!fs.existsSync(pagePath)) {
        return reply.code(404).send({ error: 'Không tìm thấy ảnh trang tài liệu trên đĩa.' });
      }

      reply.header('Content-Type', 'image/png');
      reply.header('Cache-Control', 'private, max-age=3600');
      return reply.send(fs.createReadStream(pagePath));
    }
  );

  fastify.delete<{ Params: { roomId: string; mediaId: string } }>(
    '/api/rooms/:roomId/media/:mediaId',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId, mediaId } = req.params;

      const asset = db
        .prepare(
          `SELECT id, room_id, owner_user_id, kind, storage_key FROM media_assets WHERE id = ? AND room_id = ?`
        )
        .get(mediaId, roomId) as
        | { id: string; room_id: string; owner_user_id: string; kind: string; storage_key: string }
        | undefined;

      if (!asset) {
        return reply.code(404).send({ error: 'Không tìm thấy tệp.' });
      }
      if (asset.owner_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Không có quyền xóa tệp này.' });
      }

      const roomBefore = db
        .prepare(`SELECT current_media_id FROM rooms WHERE id = ?`)
        .get(roomId) as { current_media_id: string | null } | undefined;
      const wasActiveMedia = roomBefore?.current_media_id === mediaId;

      db.prepare(`DELETE FROM media_assets WHERE id = ?`).run(mediaId);
      const now = Date.now();
      if (wasActiveMedia) {
        db.prepare(
          `UPDATE rooms
           SET current_source_type = 'none', current_media_id = NULL, state_version = state_version + 1,
               playback_paused = 1, playback_ref_pos = 0, playback_applied_at = ?
           WHERE id = ? AND current_media_id = ?`
        ).run(now, roomId, mediaId);
        coordinator?.clearLiveStrokes(roomId);
      }

      const filePath = path.join(paths.readyUploadsDir, asset.storage_key);
      fs.rmSync(filePath, { force: true });
      if (asset.kind === 'document') {
        fs.rmSync(path.join(paths.docsDir, `doc_${mediaId}`), { recursive: true, force: true });
      }

      const io = getIO();
      io?.to(roomId).emit('media:deleted', { mediaId });
      if (wasActiveMedia) {
        const updatedRoom = db
          .prepare(`SELECT state_version FROM rooms WHERE id = ?`)
          .get(roomId) as { state_version: number } | undefined;
        io?.to(roomId).emit('stage:updated', {
          sourceType: 'none',
          mediaId: null,
          playback: {
            stateVersion: updatedRoom?.state_version ?? 1,
            paused: true,
            refPositionSec: 0,
            appliedAtServerMs: now,
            playbackRate: 1,
          },
        });
        io?.to(roomId).emit('draw:clear-live');
      }
      return reply.send({ ok: true });
    }
  );
}
