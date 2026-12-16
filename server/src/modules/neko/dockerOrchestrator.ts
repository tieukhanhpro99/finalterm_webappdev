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
        timeout: 15_000,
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
    req.on('timeout', () => {
      req.destroy(new Error('Docker daemon request timed out'));
    });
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
  private inFlightByRoom = new Map<
    string,
    Promise<{ ok: true; container: ManagedNekoContainer } | { ok: false; error: string }>
  >();
  private cancelledRooms = new Set<string>();

  constructor(
    private readonly config: ServerConfig,
    private readonly paths: FauveStoragePaths
  ) {}

  isRoomStarting(roomId: string): boolean {
    return this.inFlightByRoom.has(roomId);
  }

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

  private allocateAndReservePort(): number | null {
    for (let offset = 0; offset < this.config.nekoMaxContainers; offset++) {
      const candidate = this.config.nekoPortStart + offset;
      if (!this.usedPorts.has(candidate)) {
        this.usedPorts.add(candidate);
        return candidate;
      }
    }
    return null;
  }

  async reconcileOrphans(): Promise<void> {
    if (!fs.existsSync(this.config.dockerSocketPath)) return;
    try {
      const res = await dockerRequest<Array<{ Id?: string; Names?: string[] }>>({
        socketPath: this.config.dockerSocketPath,
        method: 'GET',
        path: '/containers/json?all=1',
      });
      if (res.status !== 200 || !Array.isArray(res.data)) return;
      const activeIds = new Set(Array.from(this.byRoom.values()).map((c) => c.containerId));
      for (const c of res.data) {
        if (!c.Id || activeIds.has(c.Id)) continue;
        const isFauveNeko = (c.Names ?? []).some((n) => n.replace(/^\//, '').startsWith('fauve-neko-'));
        if (!isFauveNeko) continue;
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'POST',
          path: `/containers/${encodeURIComponent(c.Id)}/stop?t=4`,
        }).catch(() => {});
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'DELETE',
          path: `/containers/${encodeURIComponent(c.Id)}?force=true`,
        }).catch(() => {});
      }
    } catch {
      // ignore reconciliation failure
    }
  }

  async ensureRoomContainer(
    roomId: string,
    diskKey: string
  ): Promise<{ ok: true; container: ManagedNekoContainer } | { ok: false; error: string }> {
    const existing = this.byRoom.get(roomId);
    if (existing) {
      return { ok: true, container: existing };
    }

    const pending = this.inFlightByRoom.get(roomId);
    if (pending) {
      return pending;
    }

    this.cancelledRooms.delete(roomId);
    const promise = this.startRoomContainerInternal(roomId, diskKey).finally(() => {
      this.inFlightByRoom.delete(roomId);
    });
    this.inFlightByRoom.set(roomId, promise);
    return promise;
  }

  private async startRoomContainerInternal(
    roomId: string,
    diskKey: string
  ): Promise<{ ok: true; container: ManagedNekoContainer } | { ok: false; error: string }> {
    if (!fs.existsSync(this.config.dockerSocketPath)) {
      return {
        ok: false,
        error: 'Không tìm thấy Docker socket (/var/run/docker.sock) để khởi chạy Neko riêng.',
      };
    }

    const port = this.allocateAndReservePort();
    if (port === null) {
      return {
        ok: false,
        error: `Đã đạt giới hạn tối đa ${this.config.nekoMaxContainers} phòng trình duyệt chạy đồng thời trên VPS.`,
      };
    }

    let containerId: string | null = null;
    try {
      // Ensure profile directory exists inside mounted DATA_DIR/profiles and is writable by container UID 1000
      const localProfileDir = path.join(this.paths.profilesDir, diskKey);
      fs.mkdirSync(localProfileDir, { recursive: true });
      try {
        fs.chmodSync(localProfileDir, 0o777);
      } catch {
        // ignore chmod errors on restricted mounts
      }

      const containerName = `fauve-neko-${roomId.slice(0, 8)}`;
      const imageLower = this.config.nekoImage.toLowerCase();
      const isGoogleChrome = imageLower.includes('google-chrome');
      const isBrave = imageLower.includes('brave');
      const hostProfilesBase = this.config.hostProfilesDir.replace(/\/$/, '');
      const localChromeProfileDir = path.join(localProfileDir, 'chrome');
      if (isGoogleChrome) {
        fs.mkdirSync(localChromeProfileDir, { recursive: true });
        try {
          fs.chmodSync(localChromeProfileDir, 0o777);
        } catch {}
      }

      const hostProfileBind = isGoogleChrome
        ? `${hostProfilesBase}/${diskKey}/chrome:/home/neko/.config/google-chrome`
        : `${hostProfilesBase}/${diskKey}:${
            isBrave ? '/home/neko/.config/brave' : '/home/neko/.config/chromium'
          }`;
      const binds = [hostProfileBind];
      if (this.config.hostChromiumConfPath) {
        const confTarget = isGoogleChrome
          ? '/etc/neko/supervisord/google-chrome.conf:ro'
          : isBrave
            ? '/etc/neko/supervisord/brave.conf:ro'
            : '/etc/neko/supervisord/chromium.conf:ro';
        binds.push(`${this.config.hostChromiumConfPath}:${confTarget}`);
      }
      if (this.config.hostBrowserPoliciesPath) {
        const policyTarget = isGoogleChrome
          ? '/etc/opt/chrome/policies/managed/policies.json:ro'
          : isBrave
            ? '/etc/brave/policies/managed/policies.json:ro'
            : '/etc/chromium/policies/managed/policies.json:ro';
        binds.push(`${this.config.hostBrowserPoliciesPath}:${policyTarget}`);
      }

      // Remove any leftover container with the same name
      await dockerRequest({
        socketPath: this.config.dockerSocketPath,
        method: 'DELETE',
        path: `/containers/${encodeURIComponent(containerName)}?force=true`,
      }).catch(() => {});

      this.cleanProfileLocks(isGoogleChrome ? localChromeProfileDir : localProfileDir);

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
        this.usedPorts.delete(port);
        return {
          ok: false,
          error: `Không thể tạo container Neko: ${createRes.data?.message ?? createRes.status}`,
        };
      }

      containerId = createRes.data.Id;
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
        this.usedPorts.delete(port);
        return {
          ok: false,
          error: `Không thể khởi động container Neko: ${startRes.data?.message ?? startRes.status}`,
        };
      }

      if (this.cancelledRooms.has(roomId)) {
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'POST',
          path: `/containers/${encodeURIComponent(containerId)}/stop?t=4`,
        }).catch(() => {});
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'DELETE',
          path: `/containers/${encodeURIComponent(containerId)}?force=true`,
        }).catch(() => {});
        this.usedPorts.delete(port);
        return { ok: false, error: 'Phiên trình duyệt đã bị hủy.' };
      }

      const internalUrl = `http://${containerName}:8080`;
      const deadline = Date.now() + 25_000;
      let healthy = false;
      while (Date.now() < deadline && !this.cancelledRooms.has(roomId)) {
        try {
          const res = await fetch(`${internalUrl}/health`, {
            signal: AbortSignal.timeout(2500),
          });
          if (res.ok) {
            healthy = true;
            break;
          }
        } catch {
          // wait and retry
        }
        await new Promise((r) => setTimeout(r, 350));
      }

      if (this.cancelledRooms.has(roomId)) {
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'POST',
          path: `/containers/${encodeURIComponent(containerId)}/stop?t=4`,
        }).catch(() => {});
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'DELETE',
          path: `/containers/${encodeURIComponent(containerId)}?force=true`,
        }).catch(() => {});
        this.usedPorts.delete(port);
        return { ok: false, error: 'Phiên trình duyệt đã bị hủy.' };
      }

      if (!healthy) {
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'DELETE',
          path: `/containers/${encodeURIComponent(containerId)}?force=true`,
        }).catch(() => {});
        this.usedPorts.delete(port);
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
      return { ok: true, container: managed };
    } catch (err) {
      if (containerId) {
        await dockerRequest({
          socketPath: this.config.dockerSocketPath,
          method: 'DELETE',
          path: `/containers/${encodeURIComponent(containerId)}?force=true`,
        }).catch(() => {});
      }
      this.usedPorts.delete(port);
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `Lỗi khởi tạo container Neko: ${msg}` };
    }
  }

  async stopRoomContainer(roomId: string, graceSeconds = 8): Promise<void> {
    this.cancelledRooms.add(roomId);
    try {
      const inFlight = this.inFlightByRoom.get(roomId);
      if (inFlight) {
        await inFlight.catch(() => {});
      }

      const existing = this.byRoom.get(roomId);
      if (!existing) return;

      try {
        if (fs.existsSync(this.config.dockerSocketPath)) {
          // Graceful SIGTERM stop first so Chrome flushes Cookies/History/Sessions to disk
          await dockerRequest({
            socketPath: this.config.dockerSocketPath,
            method: 'POST',
            path: `/containers/${encodeURIComponent(existing.containerId)}/stop?t=${graceSeconds}`,
          }).catch(() => {});

          await dockerRequest({
            socketPath: this.config.dockerSocketPath,
            method: 'DELETE',
            path: `/containers/${encodeURIComponent(existing.containerId)}?force=true`,
          }).catch(() => {});

          const existingProfileDir = path.join(this.paths.profilesDir, existing.diskKey);
          this.cleanProfileLocks(
            this.config.nekoImage.toLowerCase().includes('google-chrome')
              ? path.join(existingProfileDir, 'chrome')
              : existingProfileDir
          );
        }
      } finally {
        this.byRoom.delete(roomId);
        this.usedPorts.delete(existing.port);
      }
    } finally {
      this.cancelledRooms.delete(roomId);
    }
  }

  async stopAll(): Promise<void> {
    const rooms = new Set<string>([
      ...this.byRoom.keys(),
      ...this.inFlightByRoom.keys(),
    ]);
    await Promise.allSettled(Array.from(rooms).map((roomId) => this.stopRoomContainer(roomId, 4)));
  }
}
