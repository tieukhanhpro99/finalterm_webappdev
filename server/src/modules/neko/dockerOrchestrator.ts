import { videoProfiles } from './videoProfiles.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { ServerConfig } from '../../config.js';
import type { FauveStoragePaths } from '../../db.js';

interface DockerRequestOptions {
  socketPath: string;
  method: string;
  path: string;
  body?: unknown;
}

function dockerRequest<T = unknown>({
  socketPath,
  method,
  path: reqPath,
  body,
}: DockerRequestOptions): Promise<{ status: number; data: T }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        socketPath,
        method,
        path: reqPath,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = text;
          if (text) {
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = text;
            }
          }
          resolve({ status: res.statusCode ?? 500, data: parsed as T });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export interface ManagedNekoContainer {
  roomId: string;
  containerId: string;
  containerName: string;
  diskKey: string;
  port: number;
  internalUrl: string;
}

export class DockerNekoOrchestrator {
  private byRoom = new Map<string, ManagedNekoContainer>();
  private usedPorts = new Set<number>();

  constructor(
    private readonly config: ServerConfig,
    private readonly paths: FauveStoragePaths
  ) {}

  private cleanProfileLocks(profileDir: string): void {
    for (const file of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      try {
        fs.rmSync(path.join(profileDir, file), { force: true });
      } catch {
        // ignore missing or locked files
      }
    }
  }

  getContainerForRoom(roomId: string): ManagedNekoContainer | null {
    return this.byRoom.get(roomId) ?? null;
  }

  private allocateFreePort(): number | null {
    for (let offset = 0; offset < this.config.nekoMaxContainers; offset++) {
      const candidate = this.config.nekoPortStart + offset;
      if (!this.usedPorts.has(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  async ensureRoomContainer(
    roomId: string,
    diskKey: string
  ): Promise<{ ok: true; container: ManagedNekoContainer } | { ok: false; error: string }> {
    const existing = this.byRoom.get(roomId);
    if (existing) {
      return { ok: true, container: existing };
    }

    if (!fs.existsSync(this.config.dockerSocketPath)) {
      return {
        ok: false,
        error: 'Không tìm thấy Docker socket (/var/run/docker.sock) để khởi chạy Neko riêng.',
      };
    }

    const port = this.allocateFreePort();
    if (port === null) {
      return {
        ok: false,
        error: `Đã đạt giới hạn tối đa ${this.config.nekoMaxContainers} phòng trình duyệt chạy đồng thời trên VPS.`,
      };
    }

    // Ensure profile directory exists inside mounted DATA_DIR/profiles and is writable by container UID 1000
    const localProfileDir = path.join(this.paths.profilesDir, diskKey);
    fs.mkdirSync(localProfileDir, { recursive: true });
    try {
      fs.chmodSync(localProfileDir, 0o777);
    } catch {
      // ignore chmod errors on restricted mounts
    }

    const containerName = `fauve-neko-${roomId.slice(0, 8)}`;
    const isBrave = this.config.nekoImage.toLowerCase().includes('brave');
    const hostProfileBind = `${this.config.hostProfilesDir.replace(/\/$/, '')}/${diskKey}:${
      isBrave ? '/home/neko/.config/brave' : '/home/neko/.config/chromium'
    }`;
    const binds = [hostProfileBind];
    if (this.config.hostChromiumConfPath) {
      binds.push(
        `${this.config.hostChromiumConfPath}:${
          isBrave ? '/etc/neko/supervisord/brave.conf:ro' : '/etc/neko/supervisord/chromium.conf:ro'
        }`
      );
    }
    if (this.config.hostBrowserPoliciesPath) {
      binds.push(
        `${this.config.hostBrowserPoliciesPath}:${
          isBrave ? '/etc/brave/policies/managed/policies.json:ro' : '/etc/chromium/policies/managed/policies.json:ro'
        }`
      );
    }

    // Remove any leftover container with the same name
    await dockerRequest({
      socketPath: this.config.dockerSocketPath,
      method: 'DELETE',
      path: `/containers/${encodeURIComponent(containerName)}?force=true`,
    }).catch(() => {});

    this.cleanProfileLocks(localProfileDir);

    const createRes = await dockerRequest<{ Id?: string; message?: string }>({
      socketPath: this.config.dockerSocketPath,
      method: 'POST',
      path: `/containers/create?name=${encodeURIComponent(containerName)}`,
      body: {
        Image: this.config.nekoImage,
        Env: [
          'NEKO_SERVER_BIND=:8080',
          'NEKO_SERVER_PROXY=true',
          'NEKO_DESKTOP_SCREEN=1280x720@30',
          'NEKO_CAPTURE_VIDEO_CODEC=vp8',
          'NEKO_CAPTURE_VIDEO_PIPELINES=' + JSON.stringify(videoProfiles),
          'NEKO_MEMBER_PROVIDER=multiuser',
          `NEKO_MEMBER_MULTIUSER_USER_PASSWORD=${this.config.nekoUserPassword}`,
          `NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD=${this.config.nekoAdminPassword}`,
          `NEKO_WEBRTC_UDPMUX=${port}`,
          `NEKO_WEBRTC_TCPMUX=${port}`,
          `NEKO_WEBRTC_NAT1TO1=${this.config.nekoPublicIp}`,
          'NEKO_WEBRTC_ICELITE=true',
        ],
        ExposedPorts: {
          [`${port}/udp`]: {},
          [`${port}/tcp`]: {},
        },
        HostConfig: {
          ShmSize: 2 * 1024 * 1024 * 1024,
          Dns: ['1.1.1.1', '8.8.8.8'],
          Binds: binds,
          NetworkMode: this.config.dockerNetwork,
          PortBindings: {
            [`${port}/udp`]: [{ HostPort: String(port) }],
            [`${port}/tcp`]: [{ HostPort: String(port) }],
          },
          RestartPolicy: { Name: 'no' },
        },
      },
    });

    if (createRes.status !== 201 || !createRes.data?.Id) {
      return {
        ok: false,
        error: `Không thể tạo container Neko: ${createRes.data?.message ?? createRes.status}`,
      };
    }

    const containerId = createRes.data.Id;
    const startRes = await dockerRequest<{ message?: string }>({
      socketPath: this.config.dockerSocketPath,
      method: 'POST',
      path: `/containers/${encodeURIComponent(containerId)}/start`,
    });

    if (startRes.status !== 204 && startRes.status !== 304) {
      await dockerRequest({
        socketPath: this.config.dockerSocketPath,
        method: 'DELETE',
        path: `/containers/${encodeURIComponent(containerId)}?force=true`,
      }).catch(() => {});
      return {
        ok: false,
        error: `Không thể khởi động container Neko: ${startRes.data?.message ?? startRes.status}`,
      };
    }

    const internalUrl = `http://${containerName}:8080`;
    const deadline = Date.now() + 25_000;
    let healthy = false;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${internalUrl}/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // wait and retry
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    if (!healthy) {
      await dockerRequest({
        socketPath: this.config.dockerSocketPath,
        method: 'DELETE',
        path: `/containers/${encodeURIComponent(containerId)}?force=true`,
      }).catch(() => {});
      return { ok: false, error: 'Container Neko khởi động quá thời gian chờ.' };
    }

    const managed: ManagedNekoContainer = {
      roomId,
      containerId,
      containerName,
      diskKey,
      port,
      internalUrl,
    };
    this.byRoom.set(roomId, managed);
    this.usedPorts.add(port);
    return { ok: true, container: managed };
  }

  async stopRoomContainer(roomId: string): Promise<void> {
    const existing = this.byRoom.get(roomId);
    if (!existing) return;

    this.byRoom.delete(roomId);
    this.usedPorts.delete(existing.port);

    if (fs.existsSync(this.config.dockerSocketPath)) {
      // Graceful SIGTERM stop first so Chromium flushes Cookies/History/Sessions to disk
      await dockerRequest({
        socketPath: this.config.dockerSocketPath,
        method: 'POST',
        path: `/containers/${encodeURIComponent(existing.containerId)}/stop?t=8`,
      }).catch(() => {});

      await dockerRequest({
        socketPath: this.config.dockerSocketPath,
        method: 'DELETE',
        path: `/containers/${encodeURIComponent(existing.containerId)}?force=true`,
      }).catch(() => {});

      this.cleanProfileLocks(path.join(this.paths.profilesDir, existing.diskKey));
    }
  }

  async stopAll(): Promise<void> {
    const rooms = Array.from(this.byRoom.keys());
    for (const roomId of rooms) {
      await this.stopRoomContainer(roomId);
    }
  }
}
