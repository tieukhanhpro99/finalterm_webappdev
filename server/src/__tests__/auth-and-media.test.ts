import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildServer } from '../index.js';

function makeValidPng(): Buffer {
  // Minimal valid PNG header + IHDR chunk
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);
}

function makeValidMp4(payloadBytes = 64): Buffer {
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

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected Set-Cookie header');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  return setCookie.split(';')[0];
}

describe('Auth, Cross-Room Security, Streaming Upload & HTTP Range 206', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-auth-'));
    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
      maxImageBytes: 2048,
      maxMp4Bytes: 4096,
      userQuotaBytes: 8192,
    });
    const addr = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = addr;
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces HttpOnly SameSite=Lax cookies, cross-room guest isolation, upload validation, Range 206 & logout revocation', async () => {
    // 1. Register Host A
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'host_a',
        password: 'password123',
        displayName: 'Host A',
      }),
    });
    assert.equal(regA.status, 201);
    const cookieHostA = extractCookie(regA);

    // 2. Host A creates Room A and Room B
    const createA = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHostA },
      body: JSON.stringify({ name: 'Room A' }),
    });
    assert.equal(createA.status, 201);
    const { room: roomA } = (await createA.json()) as { room: { id: string; code: string } };

    const createB = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHostA },
      body: JSON.stringify({ name: 'Room B' }),
    });
    assert.equal(createB.status, 201);
    const { room: roomB } = (await createB.json()) as { room: { id: string; code: string } };

    // 3. Guest joins Room A -> receives room-scoped cookie
    const joinA = await fetch(`${baseUrl}/api/rooms/${roomA.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Guest A' }),
    });
    assert.equal(joinA.status, 201);
    const cookieGuestA = extractCookie(joinA);

    // 4. Host uploads PNG & MP4 to Room A and an MP4 to Room B
    const mp4Buf = makeValidMp4(100);
    const uploadMp4A = async (roomId: string, bytes: Buffer, filename = 'clip.mp4') => {
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: 'video/mp4' }), filename);
      return fetch(`${baseUrl}/api/rooms/${roomId}/media`, {
        method: 'POST',
        headers: { Cookie: cookieHostA },
        body: form,
      });
    };

    const resMp4A = await uploadMp4A(roomA.id, mp4Buf, 'demo-a.mp4');
    assert.equal(resMp4A.status, 201);
    const { asset: assetA } = (await resMp4A.json()) as { asset: { id: string; status: string } };
    assert.equal(assetA.status, 'ready');

    const resMp4B = await uploadMp4A(roomB.id, mp4Buf, 'demo-b.mp4');
    assert.equal(resMp4B.status, 201);
    const { asset: assetB } = (await resMp4B.json()) as { asset: { id: string } };

    const pngForm = new FormData();
    pngForm.append('file', new Blob([makeValidPng()], { type: 'image/png' }), 'frame.png');
    const resPngA = await fetch(`${baseUrl}/api/rooms/${roomA.id}/media`, {
      method: 'POST',
      headers: { Cookie: cookieHostA },
      body: pngForm,
    });
    assert.equal(resPngA.status, 201);

    // 5. Reject spoofed .mp4 (plain text bytes) & clean up temp file
    const spoofForm = new FormData();
    spoofForm.append(
      'file',
      new Blob([Buffer.from('NOT_A_REAL_VIDEO_FILE')], { type: 'video/mp4' }),
      'fake.mp4'
    );
    const resSpoof = await fetch(`${baseUrl}/api/rooms/${roomA.id}/media`, {
      method: 'POST',
      headers: { Cookie: cookieHostA },
      body: spoofForm,
    });
    assert.equal(resSpoof.status, 400);
    assert.equal(fs.readdirSync(path.join(tmpDir, 'uploads', 'tmp')).length, 0);

    // 6. Reject oversized MP4 (> maxMp4Bytes 4096) & release quota
    const bigBuf = makeValidMp4(5000);
    const resTooBig = await uploadMp4A(roomA.id, bigBuf, 'huge.mp4');
    assert.equal(resTooBig.status, 413);

    const quotaRes = await fetch(`${baseUrl}/api/rooms/${roomA.id}/quota`, {
      headers: { Cookie: cookieHostA },
    });
    const { quota } = (await quotaRes.json()) as { quota: { inFlightBytes: number } };
    assert.equal(quota.inFlightBytes, 0);

    // 7. HTTP Range 206 Partial Content for Guest A on Room A MP4
    const rangeRes = await fetch(`${baseUrl}/api/media/${assetA.id}/file`, {
      headers: {
        Cookie: cookieGuestA,
        Range: 'bytes=0-15',
      },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(
      rangeRes.headers.get('content-range'),
      `bytes 0-15/${mp4Buf.length}`
    );
    const slice = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(slice.length, 16);
    assert.deepEqual(slice, mp4Buf.subarray(0, 16));

    // 8. Cross-room denial: Guest A is rejected (403) on Room B media (including Range) and Room B annotations
    const crossRangeRes = await fetch(`${baseUrl}/api/media/${assetB.id}/file`, {
      headers: {
        Cookie: cookieGuestA,
        Range: 'bytes=0-15',
      },
    });
    assert.equal(crossRangeRes.status, 403);

    const crossAnnRes = await fetch(`${baseUrl}/api/rooms/${roomB.id}/annotations`, {
      headers: { Cookie: cookieGuestA },
    });
    assert.equal(crossAnnRes.status, 403);

    // 9. Logout revokes session -> subsequent requests return 401
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieGuestA },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${baseUrl}/api/media/${assetA.id}/file`, {
      headers: { Cookie: cookieGuestA },
    });
    assert.equal(afterLogout.status, 401);
  });
});
