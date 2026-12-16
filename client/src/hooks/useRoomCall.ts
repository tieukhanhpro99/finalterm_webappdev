import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallParticipant } from '@fauve/shared';
import { tStatic } from '../i18n/translations.js';
import { api } from '../lib/api.js';
import type { FauveSocket } from '../lib/socket.js';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export interface PeerCallMedia {
  memberKey: string;
  displayName: string;
  stream: MediaStream | null;
  volume: number;
  muted: boolean;
}

export function useRoomCall(params: {
  socket: FauveSocket;
  roomId: string;
  myMemberKey: string;
  participants: CallParticipant[];
  roomJoinSeq?: number;
}) {
  const { socket, roomId, myMemberKey, participants, roomJoinSeq = 0 } = params;

  const [joined, setJoined] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [peerStreams, setPeerStreams] = useState<Record<string, MediaStream>>({});
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const [peerMuted, setPeerMuted] = useState<Record<string, boolean>>({});

  const localStreamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const makingOfferRef = useRef<Map<string, boolean>>(new Map());
  const joinedRef = useRef(false);
  const joiningRef = useRef(false);
  const mountedRef = useRef(true);
  const audioEnabledRef = useRef(audioEnabled);
  audioEnabledRef.current = audioEnabled;
  const videoEnabledRef = useRef(videoEnabled);
  videoEnabledRef.current = videoEnabled;
  const prevRoomJoinSeqRef = useRef(roomJoinSeq);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const iceLoadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const ensureIceServers = useCallback(async () => {
    if (iceLoadedRef.current) return iceServersRef.current;
    try {
      const { iceServers } = await api.getIceServers();
      if (Array.isArray(iceServers) && iceServers.length > 0) {
        iceServersRef.current = iceServers;
      }
      iceLoadedRef.current = true;
    } catch {
      // keep default STUN fallback on network/offline failure
    }
    return iceServersRef.current;
  }, []);

  useEffect(() => {
    if (roomId) {
      void ensureIceServers();
    }
  }, [roomId, ensureIceServers]);

  const closePeer = useCallback((memberKey: string) => {
    const pc = pcsRef.current.get(memberKey);
    if (pc) {
      pc.close();
      pcsRef.current.delete(memberKey);
    }
    pendingIceRef.current.delete(memberKey);
    remoteStreamsRef.current.delete(memberKey);
    makingOfferRef.current.delete(memberKey);
    setPeerStreams((prev) => {
      if (!prev[memberKey]) return prev;
      const next = { ...prev };
      delete next[memberKey];
      return next;
    });
  }, []);

  const createPeerConnection = useCallback(
    (peerKey: string): RTCPeerConnection => {
      const existing = pcsRef.current.get(peerKey);
      if (existing) return existing;

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
      });
      pcsRef.current.set(peerKey, pc);

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.onicecandidate = (ev) => {
        if (pcsRef.current.get(peerKey) !== pc) return;
        if (ev.candidate) {
          socket.emit('call:signal', {
            roomId,
            toMemberKey: peerKey,
            signalType: 'ice',
            data: ev.candidate,
          });
        }
      };

      pc.ontrack = (ev) => {
        if (pcsRef.current.get(peerKey) !== pc) return;
        let accum = remoteStreamsRef.current.get(peerKey);
        if (!accum) {
          accum = new MediaStream();
          remoteStreamsRef.current.set(peerKey, accum);
        }
        const sourceTracks = ev.streams[0]?.getTracks() ?? [ev.track];
        for (const track of sourceTracks) {
          if (!accum.getTracks().some((t) => t.id === track.id)) {
            accum.addTrack(track);
          }
        }
        setPeerStreams((prev) => ({
          ...prev,
          [peerKey]: new MediaStream(accum.getTracks()),
        }));
      };

      pc.onconnectionstatechange = () => {
        if (pcsRef.current.get(peerKey) !== pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeer(peerKey);
        }
      };

      return pc;
    },
    [socket, roomId, closePeer]
  );

  const renegotiateWithPeer = useCallback(
    async (peerKey: string, opts?: { reset?: boolean }) => {
      const pc = createPeerConnection(peerKey);
      makingOfferRef.current.set(peerKey, true);
      try {
        const offer = await pc.createOffer();
        if (pcsRef.current.get(peerKey) !== pc) return;
        await pc.setLocalDescription(offer);
        if (pcsRef.current.get(peerKey) !== pc) return;
        const desc = pc.localDescription ?? offer;
        socket.emit('call:signal', {
          roomId,
          toMemberKey: peerKey,
          signalType: 'offer',
          data: {
            type: desc.type,
            sdp: desc.sdp,
            ...(opts?.reset ? { reset: true } : {}),
          },
        });
      } catch {
        // ignore negotiation errors during teardown
      } finally {
        makingOfferRef.current.set(peerKey, false);
      }
    },
    [createPeerConnection, socket, roomId]
  );

  // Sync peers whenever callParticipants updates
  useEffect(() => {
    if (!joinedRef.current) return;

    const activePeerKeys = new Set(
      participants.filter((p) => p.memberKey !== myMemberKey).map((p) => p.memberKey)
    );

    for (const existingKey of Array.from(pcsRef.current.keys())) {
      if (!activePeerKeys.has(existingKey)) {
        closePeer(existingKey);
      }
    }

    for (const peerKey of activePeerKeys) {
      if (!pcsRef.current.has(peerKey)) {
        createPeerConnection(peerKey);
        // Deterministic initiator to prevent glare
        if (myMemberKey < peerKey) {
          void renegotiateWithPeer(peerKey);
        }
      }
    }
  }, [participants, myMemberKey, createPeerConnection, closePeer, renegotiateWithPeer]);

  // Listen for incoming WebRTC signaling for the mesh call
  useEffect(() => {
    const onSignal = async (payload: {
      fromMemberKey: string;
      fromName: string;
      signalType: 'offer' | 'answer' | 'ice';
      data: unknown;
    }) => {
      if (!joinedRef.current) return;
      const { fromMemberKey, signalType, data } = payload;

      try {
        if (signalType === 'offer') {
          const offerObj = data as RTCSessionDescriptionInit & { reset?: boolean };
          if (offerObj.reset) {
            closePeer(fromMemberKey);
          }
          const pc = createPeerConnection(fromMemberKey);
          const isPolite = myMemberKey > fromMemberKey;
          const offerCollision =
            Boolean(makingOfferRef.current.get(fromMemberKey)) || pc.signalingState !== 'stable';
          if (!offerObj.reset && offerCollision) {
            if (!isPolite) {
              return;
            }
            await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          }
          await pc.setRemoteDescription(
            new RTCSessionDescription({ type: offerObj.type, sdp: offerObj.sdp })
          );
          const pending = pendingIceRef.current.get(fromMemberKey) ?? [];
          pendingIceRef.current.delete(fromMemberKey);
          for (const cand of pending) {
            await pc.addIceCandidate(cand).catch(() => {});
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('call:signal', {
            roomId,
            toMemberKey: fromMemberKey,
            signalType: 'answer',
            data: answer,
          });
        } else if (signalType === 'answer') {
          const pc = pcsRef.current.get(fromMemberKey);
          if (!pc) return;
          await pc.setRemoteDescription(new RTCSessionDescription(data as RTCSessionDescriptionInit));
          const pending = pendingIceRef.current.get(fromMemberKey) ?? [];
          pendingIceRef.current.delete(fromMemberKey);
          for (const cand of pending) {
            await pc.addIceCandidate(cand).catch(() => {});
          }
        } else if (signalType === 'ice' && data) {
          const pc = pcsRef.current.get(fromMemberKey);
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(data as RTCIceCandidateInit).catch(() => {});
          } else {
            const list = pendingIceRef.current.get(fromMemberKey) ?? [];
            list.push(data as RTCIceCandidateInit);
            pendingIceRef.current.set(fromMemberKey, list);
          }
        }
      } catch {
        // ignore transient signaling error
      }
    };

    socket.on('call:signal', onSignal);
    return () => {
      socket.off('call:signal', onSignal);
    };
  }, [socket, roomId, myMemberKey, createPeerConnection, closePeer]);

  // Re-join active call after Socket.IO reconnect + room:join ack
  useEffect(() => {
    if (roomJoinSeq === 0 || roomJoinSeq === prevRoomJoinSeqRef.current) {
      prevRoomJoinSeqRef.current = roomJoinSeq;
      return;
    }
    prevRoomJoinSeqRef.current = roomJoinSeq;
    if (!joinedRef.current || !roomId) return;
    for (const key of Array.from(pcsRef.current.keys())) {
      closePeer(key);
    }
    socket.emit(
      'call:join',
      {
        roomId,
        audioEnabled: audioEnabledRef.current,
        videoEnabled: videoEnabledRef.current,
      },
      (ack) => {
        if (!mountedRef.current || !joinedRef.current || !ack?.ok || !ack.data) return;
        for (const p of ack.data) {
          if (p.memberKey !== myMemberKey) {
            void renegotiateWithPeer(p.memberKey, { reset: true });
          }
        }
      }
    );
  }, [roomJoinSeq, roomId, myMemberKey, socket, closePeer, renegotiateWithPeer]);

  const leaveCall = useCallback(() => {
    joinedRef.current = false;
    setJoined(false);
    setVideoEnabled(false);
    setCallError(null);
    for (const key of Array.from(pcsRef.current.keys())) {
      closePeer(key);
    }
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        track.stop();
      }
      localStreamRef.current = null;
    }
    setLocalStream(null);
    socket.emit('call:leave', { roomId });
  }, [closePeer, socket, roomId]);

  useEffect(() => {
    return () => {
      if (joinedRef.current) {
        leaveCall();
      }
    };
  }, [leaveCall]);

  const joinCall = async (withVideo = false) => {
    if (joiningRef.current || joinedRef.current) return;
    joiningRef.current = true;
    setCallError(null);
    try {
      await ensureIceServers();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: withVideo
          ? {
              width: { ideal: 640 },
              height: { ideal: 360 },
              frameRate: { ideal: 24 },
            }
          : false,
      });

      if (!mountedRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      if (localStreamRef.current) {
        for (const t of localStreamRef.current.getTracks()) t.stop();
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      joinedRef.current = true;
      setJoined(true);
      setAudioEnabled(true);
      setVideoEnabled(withVideo);

      socket.emit('call:join', {
        roomId,
        audioEnabled: true,
        videoEnabled: withVideo,
      });
    } catch (err: unknown) {
      if (mountedRef.current) {
        setCallError(
          err instanceof Error
            ? `${tStatic('micCameraPrefix')}: ${err.message}`
            : tStatic('micCameraFallback')
        );
      }
    } finally {
      joiningRef.current = false;
    }
  };

  const toggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !audioEnabled;
    for (const track of stream.getAudioTracks()) {
      track.enabled = next;
    }
    setAudioEnabled(next);
    socket.emit('call:media-state', { roomId, audioEnabled: next, videoEnabled });
  };

  const toggleCamera = async () => {
    const stream = localStreamRef.current;
    if (!stream) return;

    if (videoEnabled) {
      for (const track of stream.getVideoTracks()) {
        track.stop();
        stream.removeTrack(track);
      }
      for (const pc of pcsRef.current.values()) {
        for (const sender of pc.getSenders()) {
          if (sender.track?.kind === 'video') {
            await sender.replaceTrack(null).catch(() => {});
          }
        }
      }
      setVideoEnabled(false);
      setLocalStream(new MediaStream(stream.getTracks()));
      socket.emit('call:media-state', { roomId, audioEnabled, videoEnabled: false });
      return;
    }

    try {
      const cam = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 24 },
        },
      });
      const vTrack = cam.getVideoTracks()[0];
      if (!vTrack) return;
      if (!mountedRef.current || !joinedRef.current) {
        vTrack.stop();
        return;
      }
      stream.addTrack(vTrack);
      setLocalStream(new MediaStream(stream.getTracks()));
      setVideoEnabled(true);

      for (const [peerKey, pc] of pcsRef.current.entries()) {
        const videoSender = pc
          .getSenders()
          .find((s) => s.track?.kind === 'video' || (!s.track && pc.getTransceivers().some((tr) => tr.sender === s && tr.receiver.track?.kind === 'video')));
        if (videoSender) {
          await videoSender.replaceTrack(vTrack);
        } else {
          pc.addTrack(vTrack, stream);
          await renegotiateWithPeer(peerKey);
        }
      }
      socket.emit('call:media-state', { roomId, audioEnabled, videoEnabled: true });
    } catch {
      setCallError(tStatic('cameraEnableFailed'));
    }
  };

  const setPeerVolume = (memberKey: string, vol: number) => {
    setPeerVolumes((prev) => ({ ...prev, [memberKey]: vol }));
  };

  const togglePeerMute = (memberKey: string) => {
    setPeerMuted((prev) => ({ ...prev, [memberKey]: !prev[memberKey] }));
  };

  const remotePeers: PeerCallMedia[] = participants
    .filter((p) => p.memberKey !== myMemberKey)
    .map((p) => ({
      memberKey: p.memberKey,
      displayName: p.displayName,
      stream: peerStreams[p.memberKey] ?? null,
      volume: peerVolumes[p.memberKey] ?? 1,
      muted: Boolean(peerMuted[p.memberKey]),
    }));

  return {
    joined,
    audioEnabled,
    videoEnabled,
    callError,
    localStream,
    remotePeers,
    joinCall,
    leaveCall,
    toggleMic,
    toggleCamera,
    setPeerVolume,
    togglePeerMute,
  };
}
