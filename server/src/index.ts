import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { Server as SocketIOServer } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@fauve/shared';
import { loadConfig, type ServerConfig } from './config.js';
import { initDatabase } from './db.js';
import { registerAuthRoutes } from './modules/auth/routes.js';
import { requireSession } from './modules/auth/guards.js';
import { registerRoomRoutes } from './modules/rooms/routes.js';
import { getNekoStatus, RoomRuntimeCoordinator } from './modules/rooms/roomState.js';
import { QuotaManager } from './modules/media/quota.js';
import { registerMediaRoutes } from './modules/media/routes.js';
import { registerTusRoutes } from './modules/media/tusRoutes.js';
import { registerAnnotationRoutes } from './modules/annotations/routes.js';
import { DockerNekoOrchestrator } from './modules/neko/dockerOrchestrator.js';
import { releaseNekoSession } from './modules/neko/profileManager.js';
import { registerNekoRoutes } from './modules/neko/proxy.js';
import { attachSocketIO } from './sockets/index.js';

export async function buildServer(overrides: Partial<ServerConfig> = {}) {
  const config = loadConfig(overrides);
  const { db, paths } = initDatabase(config.dataDir);
  const coordinator = new RoomRuntimeCoordinator();
  const quotaManager = new QuotaManager();
  const orchestrator =
    config.nekoMode === 'docker' ? new DockerNekoOrchestrator(config, paths) : null;

  const fastify = Fastify({
    logger: process.env.NODE_ENV !== 'test',
    bodyLimit: 2 * 1024 * 1024, // JSON routes limit (multipart/tus use streaming/chunk limits)
    trustProxy: true,
  });

  let io: SocketIOServer<ClientToServerEvents, ServerToClientEvents> | null = null;
  const getIO = () => io;

  await fastify.register(fastifyCookie);
  await fastify.register(fastifyMultipart, {
    limits: {
      files: 1,
      fileSize: Math.max(config.maxMp4Bytes, config.maxDocumentBytes, config.maxImageBytes),
    },
  });

  fastify.get('/api/health', async () => {
    return {
      ok: true,
      nekoMode: config.nekoMode,
      timestamp: Date.now(),
    };
  });

  fastify.get('/api/rtc/ice-servers', async (req, reply) => {
    const session = requireSession(db, req, reply);
    if (!session) return;

    const iceServers: Array<{
      urls: string | string[];
      username?: string;
      credential?: string;
    }> = [{ urls: 'stun:stun.l.google.com:19302' }];

    if (config.turnUrls.length > 0 && config.turnUsername && config.turnCredential) {
      iceServers.push({
        urls: config.turnUrls,
        username: config.turnUsername,
        credential: config.turnCredential,
      });
    }

    return reply.send({ iceServers });
  });

  registerAuthRoutes(fastify, db, config, paths);
  registerRoomRoutes(fastify, db, paths, coordinator, config, orchestrator, getIO);
  registerMediaRoutes(fastify, db, paths, config, quotaManager, getIO);
  registerTusRoutes(fastify, db, paths, config, quotaManager, getIO);
  registerAnnotationRoutes(fastify, db, paths, getIO);
  registerNekoRoutes(fastify, db, paths, coordinator, config, orchestrator, getIO);

  // Serve built PWA client if present
  if (fs.existsSync(config.clientDistDir)) {
    await fastify.register(fastifyStatic, {
      root: config.clientDistDir,
      prefix: '/',
      wildcard: false,
    });

    fastify.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/socket.io')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      const indexHtml = path.join(config.clientDistDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return reply.type('text/html').send(fs.createReadStream(indexHtml));
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  io = attachSocketIO(fastify.server, db, coordinator, config);

  // Idle GC: stop idle per-room Neko containers after configured idle timeout
  const idleTimer = setInterval(() => {
    const expiredRooms = coordinator.getIdleNekoRoomIds(config.nekoIdleTimeoutMs);
    for (const roomId of expiredRooms) {
      void releaseNekoSession(db, coordinator, orchestrator, roomId).then(() => {
        io?.to(roomId).emit('neko:status', getNekoStatus(coordinator, config, roomId));
      });
    }
  }, 60_000);
  idleTimer.unref?.();

  fastify.addHook('onClose', async () => {
    clearInterval(idleTimer);
    await orchestrator?.stopAll();
    io?.close();
    fastify.server.closeAllConnections?.();
    db.close();
  });

  return { fastify, db, config, coordinator, paths, io, orchestrator };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  const { fastify, config } = await buildServer();
  await fastify.listen({ port: config.port, host: config.host });
  console.log(
    `Fauve server listening on http://${config.host}:${config.port} (NEKO_MODE=${config.nekoMode})`
  );
}
