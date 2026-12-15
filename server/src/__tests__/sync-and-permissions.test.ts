import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  RoomSnapshot,
  ServerToClientEvents,
  SocketAck,
} from '@fauve/shared';
import { buildServer } from '../index.js';
import { validateExternalBrowserUrl } from '../utils/ssrfGuard.js';

function makeValidMp4(): Buffer {
  return Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x6d, 0x70, 0x34, 0x31,
  ]);
}

function connectSocket(
  baseUrl: string,
  cookie: string
): Promise<Socket<ServerToClientEvents, ClientToServerEvents>> {
  return new Promise((resolve, reject) => {
    const s: Socket<ServerToClientEvents, ClientToServerEvents> = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Cookie: cookie },
    });
    s.once('connect', () => resolve(s));
    s.once('connect_error', (err) => {
      s.disconnect();
      reject(err);
    });
  });
}

describe('Permissions, State Versioning, 3-Sample Clock Sync (2s Skew) & SSRF Guard', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-sync-'));
    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
    });
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks private/internal URLs via SSRF Guard and allows public HTTPS', () => {
    assert.equal(validateExternalBrowserUrl('http://127.0.0.1:8080').ok, false);
    assert.equal(validateExternalBrowserUrl('http://169.254.169.254/latest/meta-data').ok, false);
    assert.equal(validateExternalBrowserUrl('file:///etc/passwd').ok, false);
    assert.equal(validateExternalBrowserUrl('http://10.0.0.5/admin').ok, false);
    const okRes = validateExternalBrowserUrl('https://example.com/watch');
    assert.equal(okRes.ok, true);
    assert.equal(okRes.url, 'https://example.com/watch');
  });

  it('enforces default view-only guest permissions, grant/revoke flow, stateVersion fencing, and 2s clock skew alignment', async () => {
    const regHost = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'host_sync',
        password: 'password123',
        displayName: 'Host Sync',
      }),
    });
    const hostCookie = regHost.headers.get('set-cookie')!.split(';')[0];

    const roomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: 'Sync Room' }),
    });
    const { room } = (await roomRes.json()) as { room: { id: string; code: string } };

    // Upload MP4
    const form = new FormData();
    form.append('file', new Blob([makeValidMp4()], { type: 'video/mp4' }), 'sync.mp4');
    const mediaRes = await fetch(`${baseUrl}/api/rooms/${room.id}/media`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
      body: form,
    });
    const { asset } = (await mediaRes.json()) as { asset: { id: string } };

    // Guest joins
    const guestRes = await fetch(`${baseUrl}/api/rooms/${room.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Guest Sync' }),
    });
    const guestCookie = guestRes.headers.get('set-cookie')!.split(';')[0];
    const { session: guestSession } = (await guestRes.json()) as {
      session: { memberKey: string };
    };

    const hostSocket = await connectSocket(baseUrl, hostCookie);
    const guestSocket = await connectSocket(baseUrl, guestCookie);

    try {
      const hostJoin = await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        hostSocket.emit('room:join', { roomId: room.id }, resolve)
      );
      assert.equal(hostJoin.ok, true);

      const guestJoin = await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        guestSocket.emit('room:join', { roomId: room.id }, resolve)
      );
      assert.equal(guestJoin.ok, true);

      // Guest cannot draw or set source by default
      const deniedDraw = await new Promise<SocketAck>((resolve) =>
        guestSocket.emit(
          'draw:live-stroke',
          {
            roomId: room.id,
            stroke: {
              id: 's1',
              tool: 'pen',
              color: '#F97316',
              width: 4,
              points: [{ x: 0.2, y: 0.3 }],
            },
          },
          resolve
        )
      );
      assert.equal(deniedDraw.ok, false);

      const deniedSource = await new Promise<SocketAck>((resolve) =>
        guestSocket.emit(
          'stage:set-source',
          { roomId: room.id, sourceType: 'mp4', mediaId: asset.id },
          resolve
        )
      );
      assert.equal(deniedSource.ok, false);

      // Host switches source to MP4 (stateVersion increments from 1 -> 2)
      const stageSwitched = await new Promise<SocketAck>((resolve) =>
        hostSocket.emit(
          'stage:set-source',
          { roomId: room.id, sourceType: 'mp4', mediaId: asset.id },
          resolve
        )
      );
      assert.equal(stageSwitched.ok, true);

      // Stale playback command with old stateVersion=1 must be rejected
      const staleCmd = await new Promise<SocketAck>((resolve) =>
        hostSocket.emit(
          'playback:command',
          { roomId: room.id, stateVersion: 1, command: 'play', positionSec: 0 },
          resolve
        )
      );
      assert.equal(staleCmd.ok, false);

      // Host grants draw permission to Guest
      const granted = await new Promise<SocketAck>((resolve) =>
        hostSocket.emit(
          'member:permissions',
          { roomId: room.id, memberKey: guestSession.memberKey, canDraw: true },
          resolve
        )
      );
      assert.equal(granted.ok, true);

      // Guest can now save an annotation at 00:24
      const annRes = await fetch(`${baseUrl}/api/rooms/${room.id}/annotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
        body: JSON.stringify({
          mediaId: asset.id,
          strokes: [
            {
              id: 'circle-24',
              tool: 'pen',
              color: '#F97316',
              width: 4,
              points: [
                { x: 0.4, y: 0.4 },
                { x: 0.5, y: 0.5 },
              ],
            },
          ],
          message: 'Kiểm tra khung hình ở 00:24',
          timestampSec: 24,
        }),
      });
      assert.equal(annRes.status, 201);
      const { annotation } = (await annRes.json()) as { annotation: { id: string } };

      // Host revokes draw permission -> guest is blocked again
      await new Promise<SocketAck>((resolve) =>
        hostSocket.emit(
          'member:permissions',
          { roomId: room.id, memberKey: guestSession.memberKey, canDraw: false },
          resolve
        )
      );
      const deniedAfterRevoke = await new Promise<SocketAck>((resolve) =>
        guestSocket.emit(
          'draw:live-stroke',
          {
            roomId: room.id,
            stroke: {
              id: 's2',
              tool: 'pen',
              color: '#F97316',
              width: 4,
              points: [{ x: 0.1, y: 0.1 }],
            },
          },
          resolve
        )
      );
      assert.equal(deniedAfterRevoke.ok, false);

      // Host clicks jump-to-annotation -> guest receives playback:state at 24s & focused annotation
      const jumpedPromise = new Promise<{ refPositionSec: number; immediate: boolean }>(
        (resolve) => {
          guestSocket.once('playback:state', (p) => resolve(p));
        }
      );
      const jumpAck = await new Promise<SocketAck>((resolve) =>
        hostSocket.emit('annotation:jump', { roomId: room.id, annotationId: annotation.id }, resolve)
      );
      assert.equal(jumpAck.ok, true);
      const jumped = await jumpedPromise;
      assert.equal(jumped.refPositionSec, 24);
      assert.equal(jumped.immediate, true);

      // Simulated 2,000 ms clock skew test with 3-sample lowest-RTT selection
      const simulatedSkewMs = 2000;
      const samples: Array<{ rttMs: number; offsetMs: number }> = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const localSend = Date.now() + simulatedSkewMs;
        const syncRes = await new Promise<{ serverTimeMs: number }>((resolve) =>
          guestSocket.emit('clock:sync', resolve)
        );
        const t1 = performance.now();
        const rttMs = t1 - t0;
        const offsetMs = syncRes.serverTimeMs - (localSend + rttMs / 2);
        samples.push({ rttMs, offsetMs });
      }
      const best = samples.reduce((a, b) => (b.rttMs < a.rttMs ? b : a));
      // Offset should compensate -2000 ms within < 40 ms
      assert.ok(Math.abs(best.offsetMs + simulatedSkewMs) < 40);
    } finally {
      hostSocket.disconnect();
      guestSocket.disconnect();
    }
  });
});
