import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import type {
  CallParticipant,
  ChatMessage,
  ClientToServerEvents,
  RoomSnapshot,
  ServerToClientEvents,
  SocketAck,
} from '@fauve/shared';
import { buildServer } from '../index.js';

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

describe('Per-Room Persistent Browser Profile, Reset, Realtime Chat & Call Mesh Signaling', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-full-'));
    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
      nekoMode: 'demo',
      turnUrls: ['turn:turn.example.com:3478?transport=udp'],
      turnUsername: 'fauve',
      turnCredential: 'secret-turn-pass',
    });
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('requires authentication for /api/rtc/ice-servers and returns STUN + TURN credentials when configured', async () => {
    const unauth = await fetch(`${baseUrl}/api/rtc/ice-servers`);
    assert.equal(unauth.status, 401);

    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'turn_tester', password: 'password123', displayName: 'Turn' }),
    });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.get('set-cookie')!.split(';')[0];

    const iceRes = await fetch(`${baseUrl}/api/rtc/ice-servers`, {
      headers: { Cookie: cookie },
    });
    assert.equal(iceRes.status, 200);
    const data = (await iceRes.json()) as {
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    };
    assert.ok(data.iceServers.some((s) => String(s.urls).includes('stun:')));
    const turn = data.iceServers.find(
      (s) => Array.isArray(s.urls) && s.urls.some((u) => u.startsWith('turn:'))
    );
    assert.ok(turn, 'Expected TURN iceServer entry');
    assert.equal(turn.username, 'fauve');
    assert.equal(turn.credential, 'secret-turn-pass');
  });

  it('gives each room its own persistent browser profile, blocks reset while active, persists chat, and relays call signals', async () => {
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice_p', password: 'password123', displayName: 'Alice' }),
    });
    const cookie1 = reg1.headers.get('set-cookie')!.split(';')[0];

    const r1 = ((await (
      await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
        body: JSON.stringify({ name: 'Alice R1' }),
      })
    ).json()) as { room: { id: string; code: string } }).room;

    const r2 = ((await (
      await fetch(`${baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
        body: JSON.stringify({ name: 'Alice R2' }),
      })
    ).json()) as { room: { id: string; code: string } }).room;

    // Each room gets its own isolated room_<roomId> disk key and can run simultaneously
    const neko1Res = await fetch(`${baseUrl}/api/rooms/${r1.id}/neko/session`, {
      headers: { Cookie: cookie1 },
    });
    assert.equal(neko1Res.status, 200);
    const neko1 = (await neko1Res.json()) as { status: { profileDiskKey: string } };
    assert.equal(neko1.status.profileDiskKey, `room_${r1.id}`);

    const neko2Res = await fetch(`${baseUrl}/api/rooms/${r2.id}/neko/session`, {
      headers: { Cookie: cookie1 },
    });
    assert.equal(neko2Res.status, 200);
    const neko2 = (await neko2Res.json()) as { status: { profileDiskKey: string } };
    assert.equal(neko2.status.profileDiskKey, `room_${r2.id}`);
    assert.notEqual(neko1.status.profileDiskKey, neko2.status.profileDiskKey);

    // Room browser profile reset blocked while running (409), succeeds after stop (200)
    const resetLocked = await fetch(`${baseUrl}/api/rooms/${r1.id}/neko/profile`, {
      method: 'DELETE',
      headers: { Cookie: cookie1 },
    });
    assert.equal(resetLocked.status, 409);

    await fetch(`${baseUrl}/api/rooms/${r1.id}/neko/stop`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });

    const resetOk = await fetch(`${baseUrl}/api/rooms/${r1.id}/neko/profile`, {
      method: 'DELETE',
      headers: { Cookie: cookie1 },
    });
    assert.equal(resetOk.status, 200);

    // Account-level profile endpoints remain intact
    const accProfile = await fetch(`${baseUrl}/api/profile`, { headers: { Cookie: cookie1 } });
    assert.equal(accProfile.status, 200);

    // Guest joins Alice R1 for Chat & Call signaling tests
    const guestJoin = await fetch(`${baseUrl}/api/rooms/${r1.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Guest Call' }),
    });
    const guestCookie = guestJoin.headers.get('set-cookie')!.split(';')[0];
    const { session: guestSession } = (await guestJoin.json()) as {
      session: { memberKey: string };
    };

    const sAlice = await connectSocket(baseUrl, cookie1);
    const sGuest = await connectSocket(baseUrl, guestCookie);

    try {
      await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        sAlice.emit('room:join', { roomId: r1.id }, resolve)
      );
      await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        sGuest.emit('room:join', { roomId: r1.id }, resolve)
      );

      // Chat persistence & broadcast
      const chatPromise = new Promise<ChatMessage>((resolve) =>
        sGuest.once('chat:message', resolve)
      );
      const chatAck = await new Promise<SocketAck<ChatMessage>>((resolve) =>
        sAlice.emit('chat:send', { roomId: r1.id, content: 'Chào cả phòng!' }, resolve)
      );
      assert.equal(chatAck.ok, true);
      const recvChat = await chatPromise;
      assert.equal(recvChat.content, 'Chào cả phòng!');

      // Call join & WebRTC signal relay
      const callListPromise = new Promise<CallParticipant[]>((resolve) =>
        sAlice.once('call:participants', resolve)
      );
      await new Promise<SocketAck<CallParticipant[]>>((resolve) =>
        sGuest.emit(
          'call:join',
          { roomId: r1.id, audioEnabled: true, videoEnabled: false },
          resolve
        )
      );
      const callList = await callListPromise;
      assert.equal(callList.length, 1);
      assert.equal(callList[0].memberKey, guestSession.memberKey);

      const signalPromise = new Promise<{ signalType: string; data: { sdp: string } }>((resolve) =>
        sGuest.once('call:signal', (p) => resolve(p as { signalType: string; data: { sdp: string } }))
      );
      sAlice.emit('call:signal', {
        roomId: r1.id,
        toMemberKey: guestSession.memberKey,
        signalType: 'offer',
        data: { sdp: 'fake-offer-sdp' },
      });
      const sig = await signalPromise;
      assert.equal(sig.signalType, 'offer');
      assert.equal(sig.data.sdp, 'fake-offer-sdp');
    } finally {
      sAlice.disconnect();
      sGuest.disconnect();
    }
  });
});
