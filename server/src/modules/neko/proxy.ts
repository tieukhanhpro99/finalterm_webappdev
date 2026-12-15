import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import WebSocket, { WebSocketServer } from 'ws';
import type { ClientToServerEvents, ServerToClientEvents } from '@fauve/shared';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';
import {
  assertRoomAccess,
  getMemberPermissions,
  requireHostUser,
  requireSession,
} from '../auth/guards.js';
import { getSessionByRawToken, parseCookieHeader, SESSION_COOKIE_NAME } from '../auth/session.js';
import { getNekoStatus, RoomRuntimeCoordinator } from '../rooms/roomState.js';
import type { DockerNekoOrchestrator } from './dockerOrchestrator.js';
import {
  acquireNekoSession,
  getRoomBrowserDiskKey,
  releaseNekoSession,
} from './profileManager.js';
import { validateExternalBrowserUrl } from '../../utils/ssrfGuard.js';

export function registerNekoRoutes(
  fastify: FastifyInstance,
  db: DatabaseSync,
  paths: FauveStoragePaths,
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig,
  orchestrator: DockerNekoOrchestrator | null,
  getIO: () => SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null
): void {
  fastify.get<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/neko/session',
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

      const perms = getMemberPermissions(db, roomId, session);
      const existing = coordinator.getNekoEntry(roomId);

      if (!existing) {
        if (!perms.isHost) {
          return reply.send({
            mode: config.nekoMode,
            active: false,
            canControl: false,
            status: getNekoStatus(coordinator, config, roomId),
          });
        }
        const acquired = await acquireNekoSession(
          db,
          coordinator,
          config,
          orchestrator,
          roomId,
          room.host_user_id
        );
        if (!acquired.ok) {
          return reply.code(409).send({ error: acquired.error });
        }
        const status = getNekoStatus(coordinator, config, roomId);
        getIO()?.to(roomId).emit('neko:status', status);
      }

      const status = getNekoStatus(coordinator, config, roomId);
      return reply.send({
        mode: config.nekoMode,
        active: true,
        canControl: perms.canControl,
        wsPath: `/api/rooms/${roomId}/neko/ws`,
        status,
      });
    }
  );

  fastify.post<{ Params: { roomId: string }; Body: { url?: string } }>(
    '/api/rooms/:roomId/neko/navigate',
    async (req, reply) => {
      const session = requireSession(db, req, reply);
      if (!session) return;
      const { roomId } = req.params;
      if (!assertRoomAccess(db, session, roomId, reply)) return;

      const perms = getMemberPermissions(db, roomId, session);
      if (!perms.canControl) {
        return reply.code(403).send({ error: 'Bạn chưa được cấp quyền điều khiển trình duyệt.' });
      }

      const check = validateExternalBrowserUrl(req.body?.url ?? '');
      if (!check.ok || !check.url) {
        return reply.code(400).send({ error: check.error });
      }

      coordinator.setNekoUrl(roomId, check.url);
      const status = getNekoStatus(coordinator, config, roomId);
      getIO()?.to(roomId).emit('neko:status', status);
      return reply.send({ url: check.url, status });
    }
  );

  fastify.post<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/neko/stop',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId } = req.params;
      const room = db
        .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
        .get(roomId) as { host_user_id: string } | undefined;

      if (!room || room.host_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Chỉ chủ phòng mới có thể dừng phiên trình duyệt.' });
      }

      await releaseNekoSession(db, coordinator, orchestrator, roomId);
      const status = getNekoStatus(coordinator, config, roomId);
      getIO()?.to(roomId).emit('neko:status', status);
      return reply.send({ status });
    }
  );

  fastify.delete<{ Params: { roomId: string } }>(
    '/api/rooms/:roomId/neko/profile',
    async (req, reply) => {
      const session = requireHostUser(db, req, reply);
      if (!session || !session.userId) return;
      const { roomId } = req.params;
      const room = db
        .prepare(`SELECT host_user_id FROM rooms WHERE id = ?`)
        .get(roomId) as { host_user_id: string } | undefined;

      if (!room || room.host_user_id !== session.userId) {
        return reply.code(403).send({ error: 'Chỉ chủ phòng mới có quyền xóa hồ sơ trình duyệt của phòng.' });
      }
      if (coordinator.getNekoEntry(roomId)) {
        return reply.code(409).send({
          error: 'Hãy bấm Dừng browser trước khi xóa cookie / lịch sử của phòng này.',
        });
      }

      const diskKey = getRoomBrowserDiskKey(roomId);
      const profileDir = path.join(paths.profilesDir, diskKey);
      fs.rmSync(profileDir, { recursive: true, force: true });
      fs.mkdirSync(profileDir, { recursive: true });
      return reply.send({ ok: true, diskKey });
    }
  );

  // Same-origin WebSocket signaling proxy to Neko v3 container
  const wss = new WebSocketServer({ noServer: true });

  fastify.server.on('upgrade', (req, netSocket, head) => {
    const pathname = (req.url ?? '').split('?')[0];
    const match = /^\/api\/rooms\/([^/]+)\/neko\/ws$/.exec(pathname);
    if (!match) return; // Let Socket.IO handle /socket.io

    const roomId = decodeURIComponent(match[1]);
    const rawToken = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    const session = getSessionByRawToken(db, rawToken);

    if (!session) {
      netSocket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      netSocket.destroy();
      return;
    }

    const perms = getMemberPermissions(db, roomId, session);
    const hasMembership =
      perms.isHost ||
      Boolean(
        db
          .prepare(`SELECT 1 FROM room_members WHERE room_id = ? AND member_key = ?`)
          .get(roomId, session.memberKey)
      );

    if (!hasMembership || (session.role === 'guest' && session.roomId !== roomId)) {
      netSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      netSocket.destroy();
      return;
    }

    wss.handleUpgrade(req, netSocket, head, (socket) => {
      if (config.nekoMode === 'demo') {
        socket.send(
          JSON.stringify({
            event: 'fauve:neko-demo',
            payload: {
              message:
                'Đang chạy ở chế độ Demo không cần Docker. Khi chạy trên Oracle ARM64 với NEKO_MODE=docker, proxy sẽ nối tới container Neko riêng gắn với hồ sơ của bạn.',
            },
          })
        );
        return;
      }

      const activeEntry = coordinator.getNekoEntry(roomId);
      const baseHttp = (activeEntry?.internalUrl ?? config.nekoInternalUrl).replace(/\/$/, '');
      const upstreamBase = baseHttp.replace(/^http/, 'ws');
      const isAdminToken = perms.canControl;
      const nekoPassword = isAdminToken ? config.nekoAdminPassword : config.nekoUserPassword;

      const pendingClientMessages: WebSocket.RawData[] = [];
      let upstream: WebSocket | null = null;
      let closedByClient = false;
      let nekoToken: string | null = null;
      let nekoSessionId: string | null = null;
      let isCurrentHost = false;
      let inFlightClaim: Promise<boolean> | null = null;
      let controlQueue: Promise<void> = Promise.resolve();

      const INTERACTIVE_CONTROL_EVENTS = new Set([
        'control/buttondown',
        'control/keydown',
        'control/paste',
        'control/scroll',
        'control/touchstart',
        'control/touchmove',
        'control/touchend',
      ]);

      const ensureHostControl = async (): Promise<boolean> => {
        if (isCurrentHost) return true;
        if (inFlightClaim) return inFlightClaim;

        inFlightClaim = (async () => {
          try {
            if (nekoToken && isAdminToken) {
              const res = await fetch(`${baseHttp}/api/room/control/take`, {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${nekoToken}`,
                },
              });
              if (res.ok) {
                isCurrentHost = true;
                return true;
              }
            }
            if (upstream && upstream.readyState === WebSocket.OPEN) {
              upstream.send(JSON.stringify({ event: 'control/request' }));
            }
            return false;
          } catch {
            return false;
          } finally {
            inFlightClaim = null;
          }
        })();

        return inFlightClaim;
      };

      const handleClientMessage = (data: WebSocket.RawData) => {
        if (!upstream || upstream.readyState !== WebSocket.OPEN) {
          pendingClientMessages.push(data);
          return;
        }
        let parsedEvent: string | undefined;
        try {
          const text = typeof data === 'string' ? data : data.toString('utf8');
          const parsed = JSON.parse(text) as { event?: string };
          parsedEvent = parsed.event;
        } catch {
          const latestPerms = getMemberPermissions(db, roomId, session);
          if (!latestPerms.canControl && Buffer.isBuffer(data)) {
            return;
          }
        }

        if (parsedEvent && parsedEvent.startsWith('control/')) {
          const latestPerms = getMemberPermissions(db, roomId, session);
          if (!latestPerms.canControl) {
            return;
          }

          controlQueue = controlQueue
            .then(async () => {
              if (!upstream || upstream.readyState !== WebSocket.OPEN || closedByClient) return;

              if (parsedEvent === 'control/take') {
                await ensureHostControl();
                return;
              }

              if (parsedEvent === 'control/release') {
                isCurrentHost = false;
                upstream.send(data);
                return;
              }

              if (INTERACTIVE_CONTROL_EVENTS.has(parsedEvent) && !isCurrentHost) {
                await ensureHostControl();
              }

              if (upstream && upstream.readyState === WebSocket.OPEN && !closedByClient) {
                upstream.send(data);
              }
            })
            .catch(() => {});
          return;
        }

        upstream.send(data);
      };

      socket.on('message', handleClientMessage);

      socket.on('close', () => {
        closedByClient = true;
        if (
          upstream &&
          (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)
        ) {
          upstream.close();
        }
      });

      void (async () => {
        try {
          const loginRes = await fetch(`${baseHttp}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              username: session.displayName,
              password: nekoPassword,
            }),
          });
          if (!loginRes.ok) {
            if (socket.readyState === WebSocket.OPEN) {
              socket.close(1011, `Neko login failed (${loginRes.status})`);
            }
            return;
          }
          const loginData = (await loginRes.json()) as { token?: string };
          if (!loginData.token || closedByClient) {
            if (socket.readyState === WebSocket.OPEN) {
              socket.close(1011, 'Neko token missing');
            }
            return;
          }

          nekoToken = loginData.token;
          upstream = new WebSocket(
            `${upstreamBase}/api/ws?token=${encodeURIComponent(loginData.token)}`
          );

          upstream.on('open', () => {
            while (pendingClientMessages.length > 0) {
              const queued = pendingClientMessages.shift();
              if (queued !== undefined) {
                handleClientMessage(queued);
              }
            }
          });

          upstream.on('message', (data: WebSocket.RawData) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(data);
            }

            if (typeof data === 'string' || (Buffer.isBuffer(data) && data.length < 65536)) {
              try {
                const raw = typeof data === 'string' ? data : data.toString('utf8');
                const msg = JSON.parse(raw) as {
                  event?: string;
                  payload?: {
                    session_id?: string;
                    has_host?: boolean;
                    host_id?: string;
                    control_host?: { has_host?: boolean; host_id?: string };
                  };
                };
                if (msg.event === 'system/init' && msg.payload) {
                  if (typeof msg.payload.session_id === 'string') {
                    nekoSessionId = msg.payload.session_id;
                  }
                  const ch = msg.payload.control_host;
                  if (ch && nekoSessionId) {
                    isCurrentHost = Boolean(ch.has_host && ch.host_id === nekoSessionId);
                  }
                } else if (msg.event === 'control/host' && msg.payload) {
                  isCurrentHost = Boolean(
                    nekoSessionId && msg.payload.has_host && msg.payload.host_id === nekoSessionId
                  );
                }
              } catch {
                // ignore non-JSON frames
              }
            }
          });

          upstream.on('close', () => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.close();
            }
          });

          upstream.on('error', () => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.close(1011, 'Neko upstream unreachable');
            }
          });
        } catch {
          if (socket.readyState === WebSocket.OPEN) {
            socket.close(1011, 'Neko login error');
          }
        }
      })();
    });
  });

  fastify.addHook('onClose', async () => {
    wss.close();
  });
}
