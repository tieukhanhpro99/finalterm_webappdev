import { io } from 'socket.io-client';

const BASE_URL = (process.env.BASE_URL || 'https://fauve.161.118.245.200.nip.io').replace(/\/$/, '');

function makeValidMp4(payloadBytes = 256 * 1024) {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x6d, 0x70, 0x34, 0x31,
  ]);
  const body = Buffer.alloc(payloadBytes);
  for (let i = 0; i < payloadBytes; i++) body[i] = i % 256;
  return Buffer.concat([header, body]);
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p = (ratio) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
    return sorted[idx];
  };
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    avg: Number((sum / sorted.length).toFixed(2)),
    p50: Number(p(0.5).toFixed(2)),
    p95: Number(p(0.95).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function connectSocket(cookie) {
  return new Promise((resolve, reject) => {
    const sock = io(BASE_URL, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: { Cookie: cookie },
    });
    const timer = setTimeout(() => reject(new Error('Socket connect timeout')), 10000);
    sock.on('connect', () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitAck(sock, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${event}`)), 10000);
    const cb = (res) => {
      clearTimeout(timer);
      resolve(res);
    };
    if (payload === undefined) {
      sock.emit(event, cb);
    } else {
      sock.emit(event, payload, cb);
    }
  });
}

async function main() {
  const ts = Date.now();
  const healthRes = await fetch(`${BASE_URL}/api/health`);
  if (!healthRes.ok) throw new Error(`Health check failed: ${healthRes.status}`);
  const health = await healthRes.json();

  // 1. Register temporary host
  const regRes = await fetch(`${BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: `bench_${ts}`,
      password: 'benchPassword123!',
      displayName: 'Bench Host',
    }),
  });
  if (regRes.status !== 201) {
    throw new Error(`Register failed: ${regRes.status} ${await regRes.text()}`);
  }
  const hostCookie = regRes.headers.get('set-cookie').split(';')[0];

  let room = null;
  let assetId = null;
  let guestCookie = null;
  let guestB_Cookie = null;
  let hostSock = null;
  let guestSock = null;

  try {
    // 2. Create two rooms (Room A for benchmark, Room B for cross-room 403 check)
    const createARes = await fetch(`${BASE_URL}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: `Bench Room A ${ts}` }),
    });
    if (createARes.status !== 201) throw new Error(`Create Room A failed: ${createARes.status}`);
    ({ room } = await createARes.json());

    const createBRes = await fetch(`${BASE_URL}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: `Bench Room B ${ts}` }),
    });
    if (createBRes.status !== 201) throw new Error(`Create Room B failed: ${createBRes.status}`);
    const { room: roomB } = await createBRes.json();

    // 3. Join guests
    const joinARes = await fetch(`${BASE_URL}/api/rooms/${room.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Bench Guest' }),
    });
    if (joinARes.status !== 201) throw new Error(`Guest join A failed: ${joinARes.status}`);
    guestCookie = joinARes.headers.get('set-cookie').split(';')[0];
    const joinAData = await joinARes.json();

    const joinBRes = await fetch(`${BASE_URL}/api/rooms/${roomB.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Other Room Guest' }),
    });
    if (joinBRes.status !== 201) throw new Error(`Guest join B failed: ${joinBRes.status}`);
    guestB_Cookie = joinBRes.headers.get('set-cookie').split(';')[0];

    // 4. Connect Host + Guest Socket.IO
    hostSock = await connectSocket(hostCookie);
    guestSock = await connectSocket(guestCookie);

    const hJoin = await emitAck(hostSock, 'room:join', { roomId: room.id });
    if (!hJoin?.ok) throw new Error(`Host room:join failed: ${JSON.stringify(hJoin)}`);
    const gJoin = await emitAck(guestSock, 'room:join', { roomId: room.id });
    if (!gJoin?.ok) throw new Error(`Guest room:join failed: ${JSON.stringify(gJoin)}`);

    await emitAck(hostSock, 'member:permissions', {
      roomId: room.id,
      memberKey: joinAData.session.memberKey,
      canDraw: true,
      canControl: false,
    });

    // 5. Clock Sync RTT (N = 30 samples across 10 x 3-sample rounds)
    const clockRtts = [];
    for (let round = 0; round < 10; round++) {
      for (let s = 0; s < 3; s++) {
        const t0 = performance.now();
        await emitAck(guestSock, 'clock:sync', undefined);
        clockRtts.push(performance.now() - t0);
      }
      await sleep(25);
    }

    // 6. Laser Propagation Latency (N = 30 samples Host -> Server -> Guest)
    const laserSamples = [];
    for (let i = 0; i < 30; i++) {
      const waitRecv = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Laser timeout #${i}`)), 5000);
        const handler = (payload) => {
          clearTimeout(timer);
          guestSock.off('laser:move', handler);
          resolve(performance.now() - tStart);
        };
        guestSock.on('laser:move', handler);
      });
      const tStart = performance.now();
      hostSock.emit('laser:move', {
        roomId: room.id,
        x: Number((0.1 + (i % 8) * 0.1).toFixed(2)),
        y: Number((0.1 + (i % 7) * 0.1).toFixed(2)),
        color: '#F97316',
        ts: Date.now(),
      });
      laserSamples.push(await waitRecv);
      await sleep(50);
    }

    // 7. Upload 256 KB MP4 & measure MP4 playback:command propagation (N = 10)
    const mp4Buf = makeValidMp4(256 * 1024);
    const form = new FormData();
    form.append('file', new Blob([mp4Buf], { type: 'video/mp4' }), 'benchmark-sample.mp4');
    const upStart = performance.now();
    const upRes = await fetch(`${BASE_URL}/api/rooms/${room.id}/media`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
      body: form,
    });
    const uploadMs = Number((performance.now() - upStart).toFixed(2));
    if (upRes.status !== 201) throw new Error(`MP4 upload failed: ${upRes.status} ${await upRes.text()}`);
    const { asset } = await upRes.json();
    assetId = asset.id;

    let currentStateVersion = hJoin.data.playback.stateVersion;
    const stagePromise = new Promise((resolve) => {
      guestSock.once('stage:updated', (data) => resolve(data.playback.stateVersion));
    });
    const setRes = await emitAck(hostSock, 'stage:set-source', {
      roomId: room.id,
      sourceType: 'mp4',
      mediaId: assetId,
    });
    if (!setRes?.ok) throw new Error(`stage:set-source failed: ${JSON.stringify(setRes)}`);
    currentStateVersion = await stagePromise;

    const playbackSamples = [];
    for (let i = 0; i < 10; i++) {
      const waitState = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`playback:state timeout #${i}`)), 5000);
        const handler = (payload) => {
          if (Math.abs(payload.refPositionSec - (i + 1)) < 0.01) {
            clearTimeout(timer);
            guestSock.off('playback:state', handler);
            resolve(performance.now() - tStart);
          }
        };
        guestSock.on('playback:state', handler);
      });
      const tStart = performance.now();
      await emitAck(hostSock, 'playback:command', {
        roomId: room.id,
        stateVersion: currentStateVersion,
        command: i % 2 === 0 ? 'seek' : 'play',
        positionSec: i + 1,
      });
      playbackSamples.push(await waitState);
      await sleep(60);
    }

    // 8. HTTP Range 206 Partial Content Latency (N = 10)
    const rangeSamples = [];
    for (let i = 0; i < 10; i++) {
      const startByte = i * 16384;
      const endByte = startByte + 65535;
      const t0 = performance.now();
      const rRes = await fetch(`${BASE_URL}/api/media/${assetId}/file`, {
        headers: {
          Cookie: guestCookie,
          Range: `bytes=${startByte}-${endByte}`,
        },
      });
      await rRes.arrayBuffer();
      const elapsed = performance.now() - t0;
      if (rRes.status !== 206) throw new Error(`Expected 206 Range response, got ${rRes.status}`);
      rangeSamples.push(elapsed);
    }

    // 9. Cross-Room & Unauthenticated Security Check
    const unauthRes = await fetch(`${BASE_URL}/api/media/${assetId}/file`);
    const crossRoomRes = await fetch(`${BASE_URL}/api/media/${assetId}/file`, {
      headers: { Cookie: guestB_Cookie },
    });

    console.log(
      JSON.stringify(
        {
          testedAtIso: new Date().toISOString(),
          baseUrl: BASE_URL,
          health,
          mp4Upload256KiBMs: uploadMs,
          clockSyncRttMs: summarize(clockRtts),
          laserRelayMs: summarize(laserSamples),
          playbackSyncRelayMs: summarize(playbackSamples),
          httpRange206Ms: summarize(rangeSamples),
          securityChecks: {
            unauthenticatedMediaStatus: unauthRes.status,
            crossRoomGuestMediaStatus: crossRoomRes.status,
          },
        },
        null,
        2
      )
    );
  } finally {
    hostSock?.disconnect();
    guestSock?.disconnect();
    if (assetId) {
      await fetch(`${BASE_URL}/api/media/${assetId}`, {
        method: 'DELETE',
        headers: { Cookie: hostCookie },
      }).catch(() => {});
    }
    if (guestCookie) {
      await fetch(`${BASE_URL}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: guestCookie },
      }).catch(() => {});
    }
    if (guestB_Cookie) {
      await fetch(`${BASE_URL}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: guestB_Cookie },
      }).catch(() => {});
    }
    await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
    }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
