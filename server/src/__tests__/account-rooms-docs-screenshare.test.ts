import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { io as ioClient, type Socket } from 'socket.io-client';
import type {
  AnnotationReply,
  ClientToServerEvents,
  MediaAsset,
  RoomSnapshot,
  RoomSummary,
  SavedAnnotation,
  ScreenShareState,
  ServerToClientEvents,
  SessionInfo,
  SocketAck,
  ViewProposal,
  ViewProposalResolvedPayload,
} from '@fauve/shared';
import { buildServer } from '../index.js';
import { setDocumentConverterForTest } from '../modules/media/documentConverter.js';
import { detectMagicMediaType } from '../modules/media/magicBytes.js';

function makeFakePdf(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
}

function makeMinimalPngBytes(tagByte = 1): Buffer {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, tagByte, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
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

describe('Account & Room Management, Document Presentation, and Screen Share Signaling', () => {
  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fauve-test-new-'));

    // Stub LibreOffice/Poppler in unit test so PDF/PPTX upload produces deterministic PNG pages
    setDocumentConverterForTest(async ({ outDir }) => {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, '1.png'), makeMinimalPngBytes(1));
      fs.writeFileSync(path.join(outDir, '2.png'), makeMinimalPngBytes(2));
      fs.writeFileSync(path.join(outDir, '3.png'), makeMinimalPngBytes(3));
      return { pageCount: 3 };
    });

    const built = await buildServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: tmpDir,
      cookieSecure: false,
      nekoMode: 'demo',
    });
    baseUrl = await built.fastify.listen({ port: 0, host: '127.0.0.1' });
    closeServer = () => built.fastify.close();
  });

  after(async () => {
    setDocumentConverterForTest(null);
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects PDF, OOXML (.pptx/.docx/.xlsx), OLE2 (.ppt/.doc/.xls) and rejects spoofed .pptx', () => {
    assert.equal(detectMagicMediaType(Buffer.from('%PDF-1.7\n'), 'deck.pdf')?.ext, 'pdf');
    assert.equal(
      detectMagicMediaType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), 'slides.pptx')?.ext,
      'pptx'
    );
    assert.equal(
      detectMagicMediaType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), 'sheet.xlsx')?.ext,
      'xlsx'
    );
    assert.equal(
      detectMagicMediaType(
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        'report.doc'
      )?.ext,
      'doc'
    );
    // Plain text spoofed as .pptx must be rejected
    assert.equal(detectMagicMediaType(Buffer.from('not a zip'), 'fake.pptx'), null);
  });

  it('supports email login, account profile update, password change revoking other sessions, and room lifecycle (rename, code regen, kick, delete)', async () => {
    // 1. Register host with email
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'khanh_uit',
        email: 'khanh@uit.edu.vn',
        displayName: 'Khánh UIT',
        password: 'password123',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie1 = reg.headers.get('set-cookie')!.split(';')[0];

    // 2. Second device logs in using EMAIL instead of username
    const login2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'KHANH@UIT.EDU.VN',
        password: 'password123',
      }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = login2.headers.get('set-cookie')!.split(';')[0];

    // 3. Update displayName and email on device 1
    const patchAcc = await fetch(`${baseUrl}/api/auth/account`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ displayName: 'Nam Khánh', email: 'namkhanh@uit.edu.vn' }),
    });
    assert.equal(patchAcc.status, 200);
    const accData = (await patchAcc.json()) as { session: SessionInfo };
    assert.equal(accData.session.displayName, 'Nam Khánh');
    assert.equal(accData.session.email, 'namkhanh@uit.edu.vn');

    // 4. Change password on device 1 -> device 2 session must be revoked (401)
    const chPw = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ currentPassword: 'password123', newPassword: 'newpassword456' }),
    });
    assert.equal(chPw.status, 200);
    const chPwData = (await chPw.json()) as { revokedOtherSessions: number };
    assert.equal(chPwData.revokedOtherSessions, 1);

    const checkDev2 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie2 } });
    assert.equal(checkDev2.status, 401);

    // 5. Create room, rename it, regenerate invite code, join guest, kick guest, then delete room
    const createRoomRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ name: 'Phòng Cũ' }),
    });
    assert.equal(createRoomRes.status, 201);
    const { room } = (await createRoomRes.json()) as { room: RoomSummary };

    const renameRes = await fetch(`${baseUrl}/api/rooms/${room.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      body: JSON.stringify({ name: 'Phòng Đã Đổi Tên' }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal(((await renameRes.json()) as { room: RoomSummary }).room.name, 'Phòng Đã Đổi Tên');

    const regenRes = await fetch(`${baseUrl}/api/rooms/${room.id}/regenerate-code`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });
    assert.equal(regenRes.status, 200);
    const nextRoom = ((await regenRes.json()) as { room: RoomSummary }).room;
    assert.notEqual(nextRoom.code, room.code);

    const guestJoin = await fetch(`${baseUrl}/api/rooms/${nextRoom.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Guest KickMe' }),
    });
    assert.equal(guestJoin.status, 201);
    const guestCookie = guestJoin.headers.get('set-cookie')!.split(';')[0];
    const guestSession = ((await guestJoin.json()) as { session: SessionInfo }).session;

    const kickRes = await fetch(
      `${baseUrl}/api/rooms/${room.id}/members/${encodeURIComponent(guestSession.memberKey)}`,
      { method: 'DELETE', headers: { Cookie: cookie1 } }
    );
    assert.equal(kickRes.status, 200);

    // Kicked guest session must now fail auth (revoked)
    const kickedCheck = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: guestCookie } });
    assert.equal(kickedCheck.status, 401);

    // Delete room
    const delRoom = await fetch(`${baseUrl}/api/rooms/${room.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie1 },
    });
    assert.equal(delRoom.status, 200);

    const listAfter = await fetch(`${baseUrl}/api/rooms`, { headers: { Cookie: cookie1 } });
    const { rooms } = (await listAfter.json()) as { rooms: RoomSummary[] };
    assert.equal(rooms.some((r) => r.id === room.id), false);
  });

  it('converts and presents documents with page sync + annotation:jump, and relays low-latency screenshare signaling', async () => {
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'doc_host', password: 'password123', displayName: 'Doc Host' }),
    });
    const hostCookie = reg.headers.get('set-cookie')!.split(';')[0];

    const rRes = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: 'Doc & Screen Room' }),
    });
    const { room } = (await rRes.json()) as { room: RoomSummary };

    const gRes = await fetch(`${baseUrl}/api/rooms/${room.code}/guest-join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Doc Viewer' }),
    });
    const guestCookie = gRes.headers.get('set-cookie')!.split(';')[0];
    const guestSession = ((await gRes.json()) as { session: SessionInfo }).session;

    // Upload valid PDF document
    const form = new FormData();
    form.append('file', new Blob([makeFakePdf()], { type: 'application/pdf' }), 'slides.pdf');
    const upRes = await fetch(`${baseUrl}/api/rooms/${room.id}/media`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
      body: form,
    });
    assert.equal(upRes.status, 201);
    const { asset } = (await upRes.json()) as { asset: MediaAsset };
    assert.equal(asset.kind, 'document');
    assert.equal(asset.pageCount, 3);

    // Guest can fetch page 2 PNG, unauthenticated is 401
    const unauthPage = await fetch(`${baseUrl}/api/media/${asset.id}/pages/2`);
    assert.equal(unauthPage.status, 401);
    const page2Res = await fetch(`${baseUrl}/api/media/${asset.id}/pages/2`, {
      headers: { Cookie: guestCookie },
    });
    assert.equal(page2Res.status, 200);
    assert.equal(page2Res.headers.get('content-type'), 'image/png');

    // Socket.IO: present document, flip to page 2, save annotation at page 2, jump back from page 3
    const sHost = await connectSocket(baseUrl, hostCookie);
    const sGuest = await connectSocket(baseUrl, guestCookie);
    try {
      const hJoin = await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        sHost.emit('room:join', { roomId: room.id }, resolve)
      );
      await new Promise<SocketAck<RoomSnapshot>>((resolve) =>
        sGuest.emit('room:join', { roomId: room.id }, resolve)
      );
      assert.ok(hJoin.ok && hJoin.data);

      await new Promise<SocketAck>((resolve) =>
        sHost.emit(
          'stage:set-source',
          { roomId: room.id, sourceType: 'document', mediaId: asset.id },
          resolve
        )
      );

      const annRes = await fetch(`${baseUrl}/api/rooms/${room.id}/annotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
        body: JSON.stringify({
          mediaId: asset.id,
          category: 'question',
          strokes: [
            {
              id: 'doc-stroke-1',
              tool: 'arrow',
              color: '#F97316',
              width: 4,
              points: [
                { x: 0.2, y: 0.3 },
                { x: 0.6, y: 0.7 },
              ],
            },
            {
              id: 'doc-stroke-2',
              tool: 'rect',
              color: '#38BDF8',
              width: 3,
              points: [
                { x: 0.1, y: 0.1 },
                { x: 0.4, y: 0.4 },
              ],
            },
          ],
          message: 'Xem kỹ biểu đồ ở trang 2',
          timestampSec: 2,
          previewDataUrl: null,
        }),
      });
      assert.equal(annRes.status, 201);
      const { annotation } = (await annRes.json()) as { annotation: SavedAnnotation };
      assert.equal(annotation.category, 'question');
      assert.equal(annotation.resolved, false);
      assert.equal(annotation.replies.length, 0);

      // Guest replies to annotation, Host marks resolved (while unauthorized guest cannot resolve)
      const replyPromise = new Promise<{ annotationId: string; reply: AnnotationReply }>((resolve) =>
        sHost.once('annotation:replied', resolve)
      );
      const replyRes = await fetch(
        `${baseUrl}/api/rooms/${room.id}/annotations/${annotation.id}/replies`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
          body: JSON.stringify({ message: 'Đồng ý, cần phóng to trục tung ở trang 2.' }),
        }
      );
      assert.equal(replyRes.status, 201);
      const { reply } = (await replyRes.json()) as { reply: AnnotationReply };
      assert.equal(reply.authorKey, guestSession.memberKey);
      const relayedReply = await replyPromise;
      assert.equal(relayedReply.annotationId, annotation.id);
      assert.equal(relayedReply.reply.id, reply.id);

      const guestResolveForbidden = await fetch(
        `${baseUrl}/api/rooms/${room.id}/annotations/${annotation.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: guestCookie },
          body: JSON.stringify({ resolved: true }),
        }
      );
      assert.equal(guestResolveForbidden.status, 403);

      const updatedAnnPromise = new Promise<SavedAnnotation>((resolve) =>
        sGuest.once('annotation:updated', resolve)
      );
      const hostResolveOk = await fetch(
        `${baseUrl}/api/rooms/${room.id}/annotations/${annotation.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
          body: JSON.stringify({ resolved: true }),
        }
      );
      assert.equal(hostResolveOk.status, 200);
      const { annotation: resolvedAnn } = (await hostResolveOk.json()) as {
        annotation: SavedAnnotation;
      };
      assert.equal(resolvedAnn.resolved, true);
      assert.equal(resolvedAnn.replies.length, 1);
      const relayedUpdated = await updatedAnnPromise;
      assert.equal(relayedUpdated.resolved, true);

      const focusPromise = new Promise<{ annotation: SavedAnnotation }>((resolve) =>
        sGuest.once('annotation:focused', resolve)
      );
      const jumpStatePromise = new Promise<{ sourceType: string; playback: { refPositionSec: number } }>(
        (resolve) => sGuest.once('stage:updated', resolve)
      );
      await new Promise<SocketAck>((resolve) =>
        sHost.emit('annotation:jump', { roomId: room.id, annotationId: annotation.id }, resolve)
      );
      const focused = await focusPromise;
      const jumpedStage = await jumpStatePromise;
      assert.equal(focused.annotation.id, annotation.id);
      assert.equal(focused.annotation.replies.length, 1);
      assert.equal(focused.annotation.resolved, true);
      assert.equal(jumpedStage.sourceType, 'document');
      assert.equal(jumpedStage.playback.refPositionSec, 2);

      // Viewer proposes inviting room to page 3, Host declines; then proposes annotation on page 2, Host accepts
      const proposalsPromise1 = new Promise<ViewProposal[]>((resolve) =>
        sHost.once('stage:proposals-updated', resolve)
      );
      const propAck1 = await new Promise<SocketAck<{ proposal: ViewProposal }>>((resolve) =>
        sGuest.emit(
          'stage:propose-view',
          { roomId: room.id, sourceType: 'document', mediaId: asset.id, positionSec: 3, note: 'Mời xem trang 3' },
          resolve
        )
      );
      assert.equal(propAck1.ok, true);
      const prop1 = propAck1.data!.proposal;
      const hostProposals1 = await proposalsPromise1;
      assert.equal(hostProposals1.length, 1);
      assert.equal(hostProposals1[0].positionSec, 3);

      // Guest cannot resolve own proposal
      const guestResolveDenied = await new Promise<SocketAck>((resolve) =>
        sGuest.emit('stage:resolve-proposal', { roomId: room.id, proposalId: prop1.id, accept: true }, resolve)
      );
      assert.equal(guestResolveDenied.ok, false);

      // Host declines proposal 1
      const resolvedDeclinedPromise = new Promise<ViewProposalResolvedPayload>((resolve) =>
        sGuest.once('stage:proposal-resolved', resolve)
      );
      const declAck = await new Promise<SocketAck>((resolve) =>
        sHost.emit('stage:resolve-proposal', { roomId: room.id, proposalId: prop1.id, accept: false }, resolve)
      );
      assert.equal(declAck.ok, true);
      const resolvedDeclined = await resolvedDeclinedPromise;
      assert.equal(resolvedDeclined.accept, false);

      // Guest proposes viewing annotation on page 2, Host accepts -> stage jumps & annotation focused
      const propAck2 = await new Promise<SocketAck<{ proposal: ViewProposal }>>((resolve) =>
        sGuest.emit(
          'stage:propose-view',
          { roomId: room.id, sourceType: 'document', mediaId: asset.id, positionSec: 2, annotationId: annotation.id },
          resolve
        )
      );
      assert.equal(propAck2.ok, true);
      const acceptResolvedPromise = new Promise<ViewProposalResolvedPayload>((resolve) =>
        sGuest.once('stage:proposal-resolved', resolve)
      );
      const acceptFocusPromise = new Promise<{ annotation: SavedAnnotation }>((resolve) =>
        sGuest.once('annotation:focused', resolve)
      );
      const accAck = await new Promise<SocketAck>((resolve) =>
        sHost.emit(
          'stage:resolve-proposal',
          { roomId: room.id, proposalId: propAck2.data!.proposal.id, accept: true },
          resolve
        )
      );
      assert.equal(accAck.ok, true);
      const acceptResolved = await acceptResolvedPromise;
      const acceptFocused = await acceptFocusPromise;
      assert.equal(acceptResolved.accept, true);
      assert.equal(acceptFocused.annotation.id, annotation.id);

      // Screen Share signaling: view-only guest cannot start screen share
      const deniedShare = await new Promise<SocketAck>((resolve) =>
        sGuest.emit('screenshare:start', { roomId: room.id, hasAudio: false, preset: 'motion' }, resolve)
      );
      assert.equal(deniedShare.ok, false);

      const shareStatusPromise = new Promise<ScreenShareState>((resolve) =>
        sGuest.once('screenshare:status', resolve)
      );
      const okShare = await new Promise<SocketAck>((resolve) =>
        sHost.emit('screenshare:start', { roomId: room.id, hasAudio: true, preset: 'motion' }, resolve)
      );
      assert.equal(okShare.ok, true);
      const shareState = await shareStatusPromise;
      assert.equal(shareState.active, true);
      assert.equal(shareState.hasAudio, true);
      assert.equal(shareState.preset, 'motion');

      // Guest requests offer -> host gets screenshare:viewer-joined; host sends offer -> guest receives
      const viewerJoinedPromise = new Promise<{ viewerKey: string }>((resolve) =>
        sHost.once('screenshare:viewer-joined', resolve)
      );
      sGuest.emit('screenshare:request-offer', { roomId: room.id });
      const vj = await viewerJoinedPromise;
      assert.equal(vj.viewerKey, guestSession.memberKey);

      const sigPromise = new Promise<{ signalType: string; data: { sdp: string } }>((resolve) =>
        sGuest.once('screenshare:signal', (p) => resolve(p as { signalType: string; data: { sdp: string } }))
      );
      sHost.emit('screenshare:signal', {
        roomId: room.id,
        toMemberKey: guestSession.memberKey,
        signalType: 'offer',
        data: { sdp: 'screenshare-offer-sdp' },
      });
      const sig = await sigPromise;
      assert.equal(sig.signalType, 'offer');
      assert.equal(sig.data.sdp, 'screenshare-offer-sdp');

      const stopPromise = new Promise<ScreenShareState>((resolve) =>
        sGuest.once('screenshare:status', resolve)
      );
      await new Promise<SocketAck>((resolve) =>
        sHost.emit('screenshare:stop', { roomId: room.id }, resolve)
      );
      const stopped = await stopPromise;
      assert.equal(stopped.active, false);
    } finally {
      sHost.disconnect();
      sGuest.disconnect();
    }
  });
});
