import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
  Stroke,
} from '@fauve/shared';
import { WebSocket, WebSocketServer } from 'ws';
import http from 'node:http';
import { buildServer } from '../index.js';
import { parseCookieHeader } from '../modules/auth/session.js';
import { detectMagicMediaType, inspectFileMagicBytes } from '../modules/media/magicBytes.js';
import { getRoomMessages } from '../modules/rooms/roomState.js';
import { validateExternalBrowserUrl } from '../utils/ssrfGuard.js';
import { isAllowedWsOrigin } from '../utils/wsOrigin.js';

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

describe('Security, Cookie, Room Join, Range, Chat & Live Undo Regressions', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  let dbRef: Awaited<ReturnType<typeof buildServer>>['db'];

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-reg-'));
    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
    });
    dbRef = built.db;
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks hex IPv4-mapped IPv6, trailing-dot localhost, fe80::/10, and internal single-label hostnames', () => {
    assert.equal(validateExternalBrowserUrl('http://[::ffff:169.254.169.254]/').ok, false);
    assert.equal(validateExternalBrowserUrl('http://[::ffff:127.0.0.1]/').ok, false);
    assert.equal(validateExternalBrowserUrl('http://[fe90::1]/').ok, false);
    assert.equal(validateExternalBrowserUrl('http://localhost./').ok, false);
    assert.equal(validateExternalBrowserUrl('http://fauve-app:3001/api/health').ok, false);
    assert.equal(validateExternalBrowserUrl('https://developer.mozilla.org/').ok, true);
  });

  it('handles malformed percent-encoded cookies without throwing URIError', async () => {
    assert.equal(parseCookieHeader('fauve_sid=%E0%A4%A', 'fauve_sid'), undefined);
    const wsRes = await fetch(`${baseUrl}/api/rooms/%E0%A4%A/neko/ws`, {
      headers: { Cookie: 'fauve_sid=%E0%A4%A' },
    });
    assert.ok(wsRes.status >= 400);
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
  });

  it('returns requiresJoin: true for non-member logged-in host, attaches via guest-join, validates Range 416, newest-100 chat, room:leave & draw:undo-live', async () => {
    const regHost1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'host_one', password: 'password123', displayName: 'Host One' }),
    });
    assert.equal(regHost1.status, 201);
    const cookieHost1 = regHost1.headers.get('set-cookie')!.split(';')[0];

    const regHost2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'host_two', password: 'password123', displayName: 'Host Two' }),
    });
    assert.equal(regHost2.status, 201);
    const cookieHost2 = regHost2.headers.get('set-cookie')!.split(';')[0];

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHost1 },
      body: JSON.stringify({ name: 'Cross Join Room' }),
    });
    const { room } = (await createRes.json()) as { room: { id: string; code: string } };

    // Host Two is logged in but not yet a member -> requiresJoin: true instead of 403
    const probeRes = await fetch(`${baseUrl}/api/rooms/${room.code}`, {
      headers: { Cookie: cookieHost2 },
    });
    assert.equal(probeRes.status, 200);
    const probeJson = (await probeRes.json()) as { requiresJoin: boolean; snapshot?: unknown };
    assert.equal(probeJson.requiresJoin, true);
    assert.equal(probeJson.snapshot, undefined);

    // Attach Host Two via guest-join -> now receives snapshot
    const attachRes = await fetch(`${baseUrl}/api/rooms/${room.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHost2 },
      body: JSON.stringify({ displayName: 'Host Two' }),
    });
    assert.equal(attachRes.status, 200);

    const afterJoinRes = await fetch(`${baseUrl}/api/rooms/${room.code}`, {
      headers: { Cookie: cookieHost2 },
    });
    assert.equal(afterJoinRes.status, 200);
    const afterJoinJson = (await afterJoinRes.json()) as { requiresJoin: boolean; snapshot?: RoomSnapshot };
    assert.equal(afterJoinJson.requiresJoin, false);
    assert.ok(afterJoinJson.snapshot);

    // Range: bytes=- must return 416
    const form = new FormData();
    form.append('file', new Blob([makeValidMp4()], { type: 'video/mp4' }), 'range.mp4');
    const upRes = await fetch(`${baseUrl}/api/rooms/${room.id}/media`, {
      method: 'POST',
      headers: { Cookie: cookieHost1 },
      body: form,
    });
    const { asset } = (await upRes.json()) as { asset: { id: string } };
    const invalidRange = await fetch(`${baseUrl}/api/media/${asset.id}/file`, {
      headers: { Cookie: cookieHost1, Range: 'bytes=-' },
    });
    assert.equal(invalidRange.status, 416);

    // Insert 120 chat messages directly and verify getRoomMessages returns messages 21..120 in ASC order
    const baseTs = Date.now();
    const stmt = dbRef.prepare(
      `INSERT INTO chat_messages (id, room_id, author_key, author_name, type, content, created_at)
       VALUES (?, ?, 'user:test', 'Tester', 'text', ?, ?)`
    );
    for (let i = 1; i <= 120; i += 1) {
      stmt.run(crypto.randomUUID(), room.id, `msg-${i}`, baseTs + i);
    }
    const recent = getRoomMessages(dbRef, room.id);
    assert.equal(recent.length, 100);
    assert.equal(recent[0].content, 'msg-21');
    assert.equal(recent[99].content, 'msg-120');

    // Socket draw:undo-live & room:leave presence cleanup
    const s1 = await connectSocket(baseUrl, cookieHost1);
    const s2 = await connectSocket(baseUrl, cookieHost2);

    await new Promise<void>((resolve, reject) => {
      s1.emit('room:join', { roomId: room.id }, (ack: SocketAck<RoomSnapshot>) =>
        ack.ok ? resolve() : reject(new Error(ack.error))
      );
    });
    await new Promise<void>((resolve, reject) => {
      s2.emit('room:join', { roomId: room.id }, (ack: SocketAck<RoomSnapshot>) =>
        ack.ok ? resolve() : reject(new Error(ack.error))
      );
    });

    const strokeId = crypto.randomUUID();
    const stroke: Stroke = {
      id: strokeId,
      tool: 'pen',
      color: '#ff0000',
      width: 4,
      points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.3 }],
    };
    await new Promise<void>((resolve) => {
      s1.emit('draw:live-stroke', { roomId: room.id, stroke }, () => resolve());
    });

    const removedPromise = new Promise<{ strokeId: string }>((resolve) => {
      s2.once('draw:stroke-removed', resolve);
    });
    s1.emit('draw:undo-live', { roomId: room.id });
    const removed = await removedPromise;
    assert.equal(removed.strokeId, strokeId);

    const membersUpdated = new Promise<RoomSnapshot['members']>((resolve) => {
      s1.once('members:updated', resolve);
    });
    s2.emit('room:leave', { roomId: room.id });
    const updatedMembers = await membersUpdated;
    const hostTwoMember = updatedMembers.find((m) => m.displayName === 'Host Two');
    assert.equal(hostTwoMember?.online, false);

    s1.disconnect();
    s2.disconnect();
  });

  it('aggregates and resets per-room browser profiles on /api/profile and blocks reset while active', async () => {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'profile_owner',
        password: 'password123',
        displayName: 'Profile Owner',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.get('set-cookie')!.split(';')[0];

    const createRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Profile Room' }),
    });
    assert.equal(createRes.status, 201);
    const { room } = (await createRes.json()) as { room: { id: string } };

    const roomProfileDir = path.join(tmpDir, 'profiles', `room_${room.id}`);
    fs.mkdirSync(roomProfileDir, { recursive: true });
    const cookiesFile = path.join(roomProfileDir, 'Cookies');
    fs.writeFileSync(cookiesFile, Buffer.alloc(1024, 0x41));

    const startRes = await fetch(`${baseUrl}/api/rooms/${room.id}/neko/session`, {
      headers: { Cookie: cookie },
    });
    assert.equal(startRes.status, 200);

    const activeProfileRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Cookie: cookie },
    });
    assert.equal(activeProfileRes.status, 200);
    const activeProfile = (
      (await activeProfileRes.json()) as {
        profile: { activeRoomId: string | null; profileBytes: number };
      }
    ).profile;
    assert.equal(activeProfile.activeRoomId, room.id);
    assert.ok(activeProfile.profileBytes >= 1024);

    const lockedReset = await fetch(`${baseUrl}/api/profile/reset`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(lockedReset.status, 409);

    const stopRes = await fetch(`${baseUrl}/api/rooms/${room.id}/neko/stop`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(stopRes.status, 200);

    const unlockedReset = await fetch(`${baseUrl}/api/profile/reset`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(unlockedReset.status, 200);
    const resetJson = (await unlockedReset.json()) as { ok: boolean; profileBytes: number };
    assert.equal(resetJson.ok, true);
    assert.equal(resetJson.profileBytes, 0);
    assert.equal(fs.existsSync(cookiesFile), false);

    const afterProfileRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Cookie: cookie },
    });
    assert.equal(afterProfileRes.status, 200);
    const afterProfile = (
      (await afterProfileRes.json()) as {
        profile: { activeRoomId: string | null; profileBytes: number };
      }
    ).profile;
    assert.equal(afterProfile.activeRoomId, null);
    assert.equal(afterProfile.profileBytes, 0);
  });

  it('validates WS Origin, prototype-safe magic bytes, OOXML [Content_Types].xml, input types, and stops screenshare on canControl revoke', async () => {
    // 1. WS Origin validation
    assert.equal(isAllowedWsOrigin(undefined, 'fauve.example.com', 'https://fauve.example.com'), true);
    assert.equal(
      isAllowedWsOrigin('https://fauve.example.com', 'fauve.example.com', 'https://fauve.example.com'),
      true
    );
    assert.equal(
      isAllowedWsOrigin('https://evil.example.com', 'fauve.example.com', 'https://fauve.example.com'),
      false
    );
    assert.equal(isAllowedWsOrigin('not-a-url', 'localhost:3001', 'http://localhost:5173'), false);

    // 2. Magic bytes prototype safety & OOXML marker check
    assert.equal(
      detectMagicMediaType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), 'evil.constructor'),
      null
    );
    const plainZipPath = path.join(tmpDir, 'fake.pptx');
    fs.writeFileSync(plainZipPath, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x01, 0x02]));
    assert.equal(await inspectFileMagicBytes(plainZipPath, 'fake.pptx'), null);

    const validOoxmlPath = path.join(tmpDir, 'real.pptx');
    fs.writeFileSync(
      validOoxmlPath,
      Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
        Buffer.from('[Content_Types].xml', 'ascii'),
      ])
    );
    assert.equal((await inspectFileMagicBytes(validOoxmlPath, 'real.pptx'))?.ext, 'pptx');

    // 3. Invalid types on /neko/navigate & /annotations return 400 instead of 500
    const regHost = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'sec_host',
        password: 'password123',
        displayName: 'Sec Host',
      }),
    });
    const hostCookie = regHost.headers.get('set-cookie')!.split(';')[0];

    const roomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: 'Sec Room' }),
    });
    const { room } = (await roomRes.json()) as { room: { id: string; code: string } };

    const badUrlRes = await fetch(`${baseUrl}/api/rooms/${room.id}/neko/navigate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ url: 12345 }),
    });
    assert.equal(badUrlRes.status, 400);

    const badAnnRes = await fetch(`${baseUrl}/api/rooms/${room.id}/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({
        mediaId: {},
        message: 'Test',
        strokes: [
          { id: 's1', tool: 'pen', color: '#fff', width: 2, points: [{ x: 0.1, y: 0.1 }] },
        ],
      }),
    });
    assert.equal(badAnnRes.status, 400);

    // 4. Revoking canControl stops active screenshare owned by that member
    const guestJoin = await fetch(`${baseUrl}/api/rooms/${room.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Sharer Guest' }),
    });
    const guestCookie = guestJoin.headers.get('set-cookie')!.split(';')[0];
    const { session: guestSession } = (await guestJoin.json()) as {
      session: { memberKey: string };
    };

    const sHost = await connectSocket(baseUrl, hostCookie);
    const sGuest = await connectSocket(baseUrl, guestCookie);
    try {
      await new Promise<void>((resolve) =>
        sHost.emit('room:join', { roomId: room.id }, () => resolve())
      );
      await new Promise<void>((resolve) =>
        sGuest.emit('room:join', { roomId: room.id }, () => resolve())
      );

      await new Promise<void>((resolve, reject) => {
        sHost.emit(
          'member:permissions',
          { roomId: room.id, memberKey: guestSession.memberKey, canControl: true },
          (ack) => (ack.ok ? resolve() : reject(new Error(ack.error)))
        );
      });

      await new Promise<void>((resolve, reject) => {
        sGuest.emit(
          'screenshare:start',
          { roomId: room.id, hasAudio: false, preset: 'motion' },
          (ack) => (ack.ok ? resolve() : reject(new Error(ack.error)))
        );
      });

      const shareCleared = new Promise<{ active: boolean }>((resolve) =>
        sHost.once('screenshare:status', (st) => {
          if (!st.active) resolve(st);
        })
      );
      await new Promise<void>((resolve, reject) => {
        sHost.emit(
          'member:permissions',
          { roomId: room.id, memberKey: guestSession.memberKey, canControl: false },
          (ack) => (ack.ok ? resolve() : reject(new Error(ack.error)))
        );
      });
      const clearedState = await shareCleared;
      assert.equal(clearedState.active, false);
    } finally {
      sHost.disconnect();
      sGuest.disconnect();
    }
  });

  it('survives non-string event payload on Neko WebSocket proxy without crashing the server', async () => {
    const nekoTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-neko-ws-'));
    const upstreamWss = new WebSocketServer({ noServer: true });
    const upstreamServer = http.createServer((req, res) => {
      if (req.url === '/api/login' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token: 'mock-neko-token' }));
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    upstreamServer.on('upgrade', (req, sock, head) => {
      upstreamWss.handleUpgrade(req, sock, head, (ws) => {
        ws.send(JSON.stringify({ event: 'system/init', payload: { session_id: 'upstream-1' } }));
      });
    });

    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
    const addr = upstreamServer.address();
    const upstreamPort = typeof addr === 'object' && addr ? addr.port : 0;

    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: nekoTmp,
      cookieSecure: false,
      nekoMode: 'single',
      nekoInternalUrl: `http://127.0.0.1:${upstreamPort}`,
    });
    const appUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });

    try {
      const reg = await fetch(`${appUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'ws_crash_host',
          password: 'password123',
          displayName: 'WS Host',
        }),
      });
      const cookie = reg.headers.get('set-cookie')!.split(';')[0];

      const roomRes = await fetch(`${appUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name: 'WS Room' }),
      });
      const { room } = (await roomRes.json()) as { room: { id: string } };

      const sessRes = await fetch(`${appUrl}/api/rooms/${room.id}/neko/session`, {
        headers: { Cookie: cookie },
      });
      assert.equal(sessRes.status, 200);

      const wsUrl = appUrl.replace(/^http/, 'ws') + `/api/rooms/${room.id}/neko/ws`;
      const clientWs = new WebSocket(wsUrl, { headers: { Cookie: cookie } });
      await new Promise<void>((resolve, reject) => {
        clientWs.once('message', () => resolve());
        clientWs.once('error', reject);
      });

      clientWs.send(JSON.stringify({ event: 1 }));
      clientWs.send(JSON.stringify({ event: { nested: true } }));
      await new Promise((r) => setTimeout(r, 80));

      const healthRes = await fetch(`${appUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      clientWs.close();
    } finally {
      upstreamWss.close();
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
      await built.fastify.close();
      fs.rmSync(nekoTmp, { recursive: true, force: true });
    }
  });
});
