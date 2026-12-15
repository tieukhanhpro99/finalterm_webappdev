import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { buildServer } from '../index.js';

function makeValidMp4(payloadBytes = 1024): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
    0x6d, 0x70, 0x34, 0x31,
  ]);
  const body = Buffer.alloc(payloadBytes);
  for (let i = 0; i < payloadBytes; i++) body[i] = (i * 7) % 256;
  return Buffer.concat([header, body]);
}

describe('Resumable tus 1.0.0 Upload Protocol', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-tus-'));
    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
      maxMp4Bytes: 1024 * 1024,
      userQuotaBytes: 4096,
    });
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates tus upload, resumes mid-file via HEAD, rejects wrong offset (409), finalizes MP4 & serves Range 206, and cleans up DELETE', async () => {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'tus_host',
        password: 'password123',
        displayName: 'Tus Host',
      }),
    });
    const cookie = reg.headers.get('set-cookie')!.split(';')[0];

    const roomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'Tus Room' }),
    });
    const { room } = (await roomRes.json()) as { room: { id: string } };

    const fullFile = makeValidMp4(1000); // 1024 bytes total
    const splitAt = 400;
    const meta = `filename ${Buffer.from('big-demo.mp4').toString('base64')},filetype ${Buffer.from('video/mp4').toString('base64')}`;

    // 1. POST create tus upload
    const createRes = await fetch(`${baseUrl}/api/rooms/${room.id}/tus`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(fullFile.length),
        'Upload-Metadata': meta,
      },
    });
    assert.equal(createRes.status, 201);
    const location = createRes.headers.get('location')!;
    assert.ok(location.includes('/tus/'));

    // 2. PATCH first chunk (0..400)
    const patch1 = await fetch(`${baseUrl}${location}`, {
      method: 'PATCH',
      headers: {
        Cookie: cookie,
        'Tus-Resumable': '1.0.0',
        'Upload-Offset': '0',
        'Content-Type': 'application/offset+octet-stream',
      },
      body: fullFile.subarray(0, splitAt),
    });
    assert.equal(patch1.status, 204);
    assert.equal(patch1.headers.get('upload-offset'), String(splitAt));

    // 3. Simulate reload/network drop: HEAD must return Upload-Offset = 400
    const headRes = await fetch(`${baseUrl}${location}`, {
      method: 'HEAD',
      headers: { Cookie: cookie, 'Tus-Resumable': '1.0.0' },
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('upload-offset'), String(splitAt));

    // 4. Reject mismatched offset with 409
    const badPatch = await fetch(`${baseUrl}${location}`, {
      method: 'PATCH',
      headers: {
        Cookie: cookie,
        'Tus-Resumable': '1.0.0',
        'Upload-Offset': '0',
        'Content-Type': 'application/offset+octet-stream',
      },
      body: fullFile.subarray(0, 10),
    });
    assert.equal(badPatch.status, 409);

    // 5. PATCH remaining chunk (400..end) -> completes & promotes to ready MediaAsset
    const patch2 = await fetch(`${baseUrl}${location}`, {
      method: 'PATCH',
      headers: {
        Cookie: cookie,
        'Tus-Resumable': '1.0.0',
        'Upload-Offset': String(splitAt),
        'Content-Type': 'application/offset+octet-stream',
      },
      body: fullFile.subarray(splitAt),
    });
    assert.equal(patch2.status, 204);
    const mediaId = patch2.headers.get('x-media-id');
    assert.ok(mediaId);

    // 6. Serve promoted MP4 via HTTP Range 206
    const rangeRes = await fetch(`${baseUrl}/api/media/${mediaId}/file`, {
      headers: { Cookie: cookie, Range: 'bytes=10-25' },
    });
    assert.equal(rangeRes.status, 206);
    const slice = Buffer.from(await rangeRes.arrayBuffer());
    assert.deepEqual(slice, fullFile.subarray(10, 26));

    // 7. Create second tus upload & cancel via DELETE -> .part deleted & quota freed
    const create2 = await fetch(`${baseUrl}/api/rooms/${room.id}/tus`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Tus-Resumable': '1.0.0',
        'Upload-Length': '2048',
        'Upload-Metadata': meta,
      },
    });
    assert.equal(create2.status, 201);
    const loc2 = create2.headers.get('location')!;

    const delRes = await fetch(`${baseUrl}${loc2}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, 'Tus-Resumable': '1.0.0' },
    });
    assert.equal(delRes.status, 204);
    assert.equal(fs.readdirSync(path.join(tmpDir, 'uploads', 'tmp')).length, 0);
  });
});
