import type { DatabaseSync } from 'node:sqlite';
import type { ServerConfig } from '../../config.js';
import type { RoomRuntimeCoordinator } from '../rooms/roomState.js';
import type { DockerNekoOrchestrator } from './dockerOrchestrator.js';

export interface AcquireProfileResult {
  ok: boolean;
  diskKey?: string;
  internalUrl?: string;
  port?: number | null;
  error?: string;
}

export function getRoomBrowserDiskKey(roomId: string): string {
  return `room_${roomId}`;
}

const acquireInFlight = new Map<string, Promise<AcquireProfileResult>>();

export async function acquireNekoSession(
  _db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  config: ServerConfig,
  orchestrator: DockerNekoOrchestrator | null,
  roomId: string,
  _hostUserId: string
): Promise<AcquireProfileResult> {
  const existing = coordinator.getNekoEntry(roomId);
  if (existing) {
    return {
      ok: true,
      diskKey: existing.profileKey,
      internalUrl: existing.internalUrl,
      port: existing.port,
    };
  }

  const inflight = acquireInFlight.get(roomId);
  if (inflight) {
    return inflight;
  }

  const promise = (async (): Promise<AcquireProfileResult> => {
    // Single mode (submission milestone): limit to 1 active Neko session on VPS
    if (config.nekoMode === 'single') {
      const anyOther = coordinator.getAnyActiveNekoEntry();
      if (anyOther && anyOther.roomId !== roomId) {
        return {
          ok: false,
          error:
            'VPS đang chạy một phiên Neko ở phòng khác. Hãy dừng phiên cũ trước khi mở trình duyệt mới (giới hạn 1 phiên cho chế độ single).',
        };
      }
    }

    // Each room owns its own isolated persistent browser profile directory
    const diskKey = getRoomBrowserDiskKey(roomId);

    let internalUrl = config.nekoInternalUrl;
    let port: number | null = config.nekoMode === 'single' ? config.nekoPortStart : null;

    if (config.nekoMode === 'docker') {
      if (!orchestrator) {
        return { ok: false, error: 'Docker orchestrator chưa sẵn sàng.' };
      }
      const spawned = await orchestrator.ensureRoomContainer(roomId, diskKey);
      if (!spawned.ok) {
        return { ok: false, error: spawned.error };
      }
      internalUrl = spawned.container.internalUrl;
      port = spawned.container.port;
    }

    const stillExists = _db.prepare(`SELECT 1 FROM rooms WHERE id = ?`).get(roomId);
    if (!stillExists) {
      await releaseNekoSession(_db, coordinator, orchestrator, roomId);
      return { ok: false, error: 'Phòng không còn tồn tại.' };
    }

    coordinator.setNekoEntry({
      roomId,
      profileKey: diskKey,
      internalUrl,
      port,
      currentUrl: 'https://www.youtube.com',
      lastActiveAt: Date.now(),
    });

    return { ok: true, diskKey, internalUrl, port };
  })().finally(() => {
    acquireInFlight.delete(roomId);
  });

  acquireInFlight.set(roomId, promise);
  return promise;
}

export async function releaseNekoSession(
  _db: DatabaseSync,
  coordinator: RoomRuntimeCoordinator,
  orchestrator: DockerNekoOrchestrator | null,
  roomId: string
): Promise<void> {
  coordinator.closeNekoSocketsByRoom(roomId);
  coordinator.removeNekoEntry(roomId);
  if (orchestrator) {
    await orchestrator.stopRoomContainer(roomId);
  }
}
