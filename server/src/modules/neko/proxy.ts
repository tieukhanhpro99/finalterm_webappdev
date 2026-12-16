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
  hasRoomAccess,
  requireHostUser,
  requireSession,
} from '../auth/guards.js';
import {
  getSessionByRawToken,
  isSessionActive,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
} from '../auth/session.js';
import {
  getNekoStatus,
  type RegisteredNekoSocket,
  RoomRuntimeCoordinator,
} from '../rooms/roomState.js';
import type { DockerNekoOrchestrator } from './dockerOrchestrator.js';
import {
  acquireNekoSession,
  getRoomBrowserDiskKey,
  releaseNekoSession,
} from './profileManager.js';
import { validateExternalBrowserUrl } from '../../utils/ssrfGuard.js';
import { isAllowedWsOrigin } from '../../utils/wsOrigin.js';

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

  fastify.post<{ Params: { roomId: string }; Body: { url?: unknown } }>(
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

      if (typeof req.body?.url !== 'string') {
        return reply.code(400).send({ error: 'URL không hợp lệ.' });
      }
      const check = validateExternalBrowserUrl(req.body.url);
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
      if (config.nekoMode === 'single') {
        return reply.code(409).send({
          error: 'Chế độ single dùng chung hồ sơ; đặt lại hồ sơ theo từng phòng chỉ khả dụng ở chế độ docker.',
        });
      }
      if (coordinator.getNekoEntry(roomId) || orchestrator?.isRoomStarting(roomId)) {
        return reply.code(409).send({
          error: 'Hãy bấm Dừng browser trước khi xóa cookie / lịch sử của phòng này.',
        });
      }

      const diskKey = getRoomBrowserDiskKey(roomId);
      const profileDir = path.join(paths.profilesDir, diskKey);
      await fs.promises.rm(profileDir, { recursive: true, force: true });
      await fs.promises.mkdir(profileDir, { recursive: true });
      return reply.send({ ok: true, diskKey });
    }
  );

  // Same-origin WebSocket signaling proxy to Neko v3 container
  const wss = new WebSocketServer({ noServer: true });

  fastify.server.on('upgrade', (req, netSocket, head) => {
    const pathname = (req.url ?? '').split('?')[0];
    const match = /^\/api\/rooms\/([^/]+)\/neko\/ws$/.exec(pathname);
    if (!match) return; // Let Socket.IO handle /socket.io

    if (!isAllowedWsOrigin(req.headers.origin, req.headers.host, config.publicOrigin)) {
      netSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      netSocket.destroy();
      return;
    }

    let roomId: string;
    try {
      roomId = decodeURIComponent(match[1]);
    } catch {
      netSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      netSocket.destroy();
      return;
    }
    const rawToken = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    const session = getSessionByRawToken(db, rawToken);

    if (!session) {
      netSocket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      netSocket.destroy();
      return;
    }

    if (!hasRoomAccess(db, session, roomId)) {
      netSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      netSocket.destroy();
      return;
    }
    const perms = getMemberPermissions(db, roomId, session);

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
      if (!activeEntry) {
        socket.close(4404, 'Trình duyệt của phòng chưa được khởi động.');
        return;
      }

      const baseHttp = activeEntry.internalUrl.replace(/\/$/, '');
      const upstreamBase = baseHttp.replace(/^http/, 'ws');
      const isAdminToken = perms.canControl;
      const nekoPassword = isAdminToken ? config.nekoAdminPassword : config.nekoUserPassword;

      const pendingClientMessages: Array<{ data: WebSocket.RawData; isBinary: boolean }> = [];
      let upstream: WebSocket | null = null;
      let closedByClient = false;
      let nekoToken: string | null = null;
      let nekoSessionId: string | null = null;
      let isCurrentHost = false;
      let inFlightClaim: Promise<boolean> | null = null;
      let controlQueue: Promise<void> = Promise.resolve();

      const registeredSocket: RegisteredNekoSocket = {
        roomId,
        memberKey: session.memberKey,
        sessionId: session.sessionId,
        userId: session.userId,
        close: () => {
          closedByClient = true;
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close(4403, 'Phiên làm việc hoặc quyền truy cập đã kết thúc.');
          }
          if (
            upstream &&
            (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)
          ) {
            upstream.close();
          }
        },
      };
      coordinator.registerNekoSocket(registeredSocket);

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
                signal: AbortSignal.timeout(5000),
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

      const MAX_PENDING_MESSAGES = 64;

      const handleClientMessage = (data: WebSocket.RawData, isBinary: boolean) => {
        if (!isSessionActive(db, session.sessionId) || !hasRoomAccess(db, session, roomId)) {
          registeredSocket.close();
          return;
        }
        if (!upstream || upstream.readyState !== WebSocket.OPEN) {
          if (pendingClientMessages.length >= MAX_PENDING_MESSAGES) {
            pendingClientMessages.shift();
          }
          pendingClientMessages.push({ data, isBinary });
          return;
        }
        let parsedEvent: string | undefined;
        try {
          const text = typeof data === 'string' ? data : data.toString('utf8');
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object' && typeof (parsed as { event?: unknown }).event === 'string') {
            parsedEvent = (parsed as { event: string }).event;
          }
        } catch {
          const latestPerms = getMemberPermissions(db, roomId, session);
          if (!latestPerms.canControl && isBinary) {
            return;
          }
        }

        const isPrivilegedPrefix =
          parsedEvent !== undefined &&
          (parsedEvent.startsWith('control/') ||
            parsedEvent.startsWith('screen/') ||
            parsedEvent.startsWith('keyboard/') ||
            parsedEvent.startsWith('admin/') ||
            parsedEvent.startsWith('broadcast/'));

        if (isPrivilegedPrefix && parsedEvent) {
          const latestPerms = getMemberPermissions(db, roomId, session);
          if (!latestPerms.canControl) {
            return;
          }

          if (parsedEvent.startsWith('control/')) {
            controlQueue = controlQueue
              .then(async () => {
                if (!upstream || upstream.readyState !== WebSocket.OPEN || closedByClient) return;

                if (parsedEvent === 'control/take') {
                  await ensureHostControl();
                  return;
                }

                if (parsedEvent === 'control/release') {
                  isCurrentHost = false;
                  upstream.send(data, { binary: isBinary });
                  return;
                }

                if (INTERACTIVE_CONTROL_EVENTS.has(parsedEvent) && !isCurrentHost) {
                  await ensureHostControl();
                }

                if (upstream && upstream.readyState === WebSocket.OPEN && !closedByClient) {
                  upstream.send(data, { binary: isBinary });
                }
              })
              .catch(() => {});
            return;
          }
        }

        upstream.send(data, { binary: isBinary });
      };

      socket.on('message', (data, isBinary) => {
        try {
          handleClientMessage(data, isBinary);
        } catch (err) {
          console.error('[neko proxy client message]', err);
        }
      });

      socket.on('close', () => {
        closedByClient = true;
        coordinator.unregisterNekoSocket(registeredSocket);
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
            signal: AbortSignal.timeout(5000),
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
            const batch = pendingClientMessages.splice(0);
            for (const queued of batch) {
              if (closedByClient || !upstream || upstream.readyState !== WebSocket.OPEN) break;
              try {
                handleClientMessage(queued.data, queued.isBinary);
              } catch (err) {
                console.error('[neko proxy queued message]', err);
              }
            }
          });

          upstream.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(data, { binary: isBinary });
            }

            if (!isBinary || (Buffer.isBuffer(data) && data.length < 65536)) {
              try {
                const raw = typeof data === 'string' ? data : data.toString('utf8');
                const msg = JSON.parse(raw) as {
                  event?: string;
                  payload?: {
                    session_id?: string;
                    has_host?: boolean;
                    host_id?: string;
                    control_host?: { has_host?: boolean; host_id?: string };
                    control?: { has_host?: boolean; host_id?: string };
                  };
                };
                if (msg.event === 'system/init' && msg.payload) {
                  if (typeof msg.payload.session_id === 'string') {
                    nekoSessionId = msg.payload.session_id;
                  }
                  const ch = msg.payload.control_host ?? msg.payload.control;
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
            coordinator.unregisterNekoSocket(registeredSocket);
            if (socket.readyState === WebSocket.OPEN) {
              socket.close();
            }
          });

          upstream.on('error', () => {
            coordinator.unregisterNekoSocket(registeredSocket);
            if (socket.readyState === WebSocket.OPEN) {
              socket.close(1011, 'Neko upstream unreachable');
            }
          });
        } catch {
          coordinator.unregisterNekoSocket(registeredSocket);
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
