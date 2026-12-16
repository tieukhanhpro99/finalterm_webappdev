import { preferLowDelay } from '../lib/streamQuality.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomMember, ScreenShareState, WebRtcStatsSnapshot } from '@fauve/shared';
import { tStatic } from '../i18n/translations.js';
import { api } from '../lib/api.js';
import type { FauveSocket } from '../lib/socket.js';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export function useScreenShare(params: {
  socket: FauveSocket;
  roomId: string;
  myMemberKey: string;
  screenShare: ScreenShareState;
  members: RoomMember[];
  roomJoinSeq?: number;
  onStatsUpdate?: (stats: WebRtcStatsSnapshot | null) => void;
}) {
  const { socket, roomId, myMemberKey, screenShare, members, roomJoinSeq = 0, onStatsUpdate } = params;

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const viewerOfferSeqRef = useRef<Map<string, number>>(new Map());
  const incomingOfferSeqRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const iceLoadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isSharer = screenShare.active && screenShare.sharerKey === myMemberKey;
  const isSharerRef = useRef(isSharer);
  isSharerRef.current = isSharer;

  const ensureIceServers = useCallback(async () => {
    if (iceLoadedRef.current) return iceServersRef.current;
    try {
      const { iceServers } = await api.getIceServers();
      if (Array.isArray(iceServers) && iceServers.length > 0) {
        iceServersRef.current = iceServers;
      }
      iceLoadedRef.current = true;
    } catch {
      // keep default STUN fallback
    }
    return iceServersRef.current;
  }, []);

  useEffect(() => {
    if (roomId) {
      void ensureIceServers();
    }
  }, [roomId, ensureIceServers]);

  const closePeer = useCallback((peerKey: string) => {
    const pc = pcsRef.current.get(peerKey);
    if (pc) {
      pc.close();
      pcsRef.current.delete(peerKey);
    }
    pendingIceRef.current.delete(peerKey);
  }, []);

  const closeAllPeers = useCallback(() => {
    for (const pc of pcsRef.current.values()) {
      pc.close();
    }
    pcsRef.current.clear();
    pendingIceRef.current.clear();
  }, []);

  const stopLocalCapture = useCallback(() => {
    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) {
        t.stop();
      }
      localStreamRef.current = null;
      setLocalStream(null);
    }
  }, []);

  const stopScreenShare = useCallback(() => {
    stopLocalCapture();
    closeAllPeers();
    setRemoteStream(null);
    onStatsUpdate?.(null);
    if (roomId) {
      socket.emit('screenshare:stop', { roomId });
    }
  }, [stopLocalCapture, closeAllPeers, roomId, socket, onStatsUpdate]);

  // Helper to configure low-latency RTP sender parameters (high bitrate + framerate preference)
  const tuneSenderForLowLatency = useCallback(
    async (pc: RTCPeerConnection, preset: 'motion' | 'detail') => {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue;
        try {
          const p = sender.getParameters();
          if (!p.encodings || p.encodings.length === 0) {
            p.encodings = [{}];
          }
          p.encodings[0].maxBitrate = preset === 'motion' ? 3_500_000 : 2_500_000;
          p.degradationPreference =
            preset === 'motion' ? 'balanced' : 'maintain-resolution';
          await sender.setParameters(p);
        } catch {
          // ignore browser-specific parameter rejections
        }
      }
    },
    []
  );

  const createOfferForViewer = useCallback(
    async (viewerKey: string, stream: MediaStream, preset: 'motion' | 'detail') => {
      const seq = (viewerOfferSeqRef.current.get(viewerKey) ?? 0) + 1;
      viewerOfferSeqRef.current.set(viewerKey, seq);

      await ensureIceServers();
      if (viewerOfferSeqRef.current.get(viewerKey) !== seq || localStreamRef.current !== stream) {
        return;
      }
      closePeer(viewerKey);

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcsRef.current.set(viewerKey, pc);

      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }

      pc.onicecandidate = (ev) => {
        if (pcsRef.current.get(viewerKey) !== pc) return;
        if (ev.candidate) {
          socket.emit('screenshare:signal', {
            roomId,
            toMemberKey: viewerKey,
            signalType: 'ice',
            data: ev.candidate,
          });
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (pcsRef.current.get(viewerKey) === pc) {
            closePeer(viewerKey);
          }
        }
      };

      await tuneSenderForLowLatency(pc, preset);
      if (viewerOfferSeqRef.current.get(viewerKey) !== seq || pcsRef.current.get(viewerKey) !== pc) {
        return;
      }

      try {
        const offer = await pc.createOffer();
        if (viewerOfferSeqRef.current.get(viewerKey) !== seq || pcsRef.current.get(viewerKey) !== pc) {
          return;
        }
        await pc.setLocalDescription(offer);
        if (viewerOfferSeqRef.current.get(viewerKey) !== seq || pcsRef.current.get(viewerKey) !== pc) {
          return;
        }
        socket.emit('screenshare:signal', {
          roomId,
          toMemberKey: viewerKey,
          signalType: 'offer',
          data: offer,
        });
      } catch {
        // ignore negotiation failure on teardown
      }
    },
    [ensureIceServers, closePeer, socket, roomId, tuneSenderForLowLatency]
  );

  const startScreenShare = useCallback(
    async (preset: 'motion' | 'detail' = 'motion', preferTab = false) => {
      setShareError(null);
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setShareError(tStatic('screenShareUnsupported'));
        return;
      }
      try {
        // Keep the browser picker in the user gesture. Offers load ICE servers later.
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            ...(preferTab ? { displaySurface: 'browser' } : {}),
            frameRate: preset === 'motion' ? { ideal: 60, max: 60 } : { ideal: 30, max: 30 },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          } as MediaTrackConstraints,
        });

        if (!mountedRef.current) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          if ('contentHint' in videoTrack) {
            videoTrack.contentHint = preset;
          }
          videoTrack.onended = () => {
            stopScreenShare();
          };
        }

        stopLocalCapture();
        closeAllPeers();
        setRemoteStream(null);

        localStreamRef.current = stream;
        setLocalStream(stream);

        const hasAudio = stream.getAudioTracks().length > 0;
        socket.emit(
          'screenshare:start',
          { roomId, hasAudio, preset },
          (ack) => {
            if (!mountedRef.current) return;
            if (ack && !ack.ok) {
              setShareError(ack.error ?? tStatic('screenShareStartError'));
              stopLocalCapture();
              return;
            }
          }
        );
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          return;
        }
        setShareError(
          err instanceof Error ? `${tStatic('screenShareGenericError')}: ${err.message}` : tStatic('screenShareGenericError')
        );
      }
    },
    [
      stopScreenShare,
      stopLocalCapture,
      closeAllPeers,
      socket,
      roomId,
      members,
      myMemberKey,
      createOfferForViewer,
    ]
  );

  // Clean up when screenShare ends remotely or re-request offer on initial join / reconnect
  useEffect(() => {
    if (!screenShare.active) {
      stopLocalCapture();
      closeAllPeers();
      setRemoteStream(null);
      onStatsUpdate?.(null);
    } else if (roomId && roomJoinSeq > 0 && screenShare.sharerKey && screenShare.sharerKey !== myMemberKey) {
      // Request offer if late joiner, missed initial offer, or Socket.IO reconnected
      socket.emit('screenshare:request-offer', { roomId });
    }
  }, [
    screenShare.active,
    screenShare.sharerKey,
    myMemberKey,
    roomId,
    roomJoinSeq,
    socket,
    stopLocalCapture,
    closeAllPeers,
    onStatsUpdate,
  ]);

  // Handle late viewer requests & WebRTC offer/answer/ice signaling
  useEffect(() => {
    const onViewerJoined = ({ viewerKey }: { viewerKey: string; viewerName: string }) => {
      const stream = localStreamRef.current;
      if (!stream) return;
      void createOfferForViewer(viewerKey, stream, screenShare.preset);
    };

    const onSignal = async (payload: {
      fromMemberKey: string;
      fromName: string;
      signalType: 'offer' | 'answer' | 'ice';
      data: unknown;
    }) => {
      const { fromMemberKey, signalType, data } = payload;

      try {
        if (signalType === 'offer') {
          const seq = (incomingOfferSeqRef.current.get(fromMemberKey) ?? 0) + 1;
          incomingOfferSeqRef.current.set(fromMemberKey, seq);

          await ensureIceServers();
          if (incomingOfferSeqRef.current.get(fromMemberKey) !== seq || !mountedRef.current) {
            return;
          }
          closePeer(fromMemberKey);
          const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
          pcsRef.current.set(fromMemberKey, pc);

          pc.onicecandidate = (ev) => {
            if (pcsRef.current.get(fromMemberKey) !== pc) return;
            if (ev.candidate) {
              socket.emit('screenshare:signal', {
                roomId,
                toMemberKey: fromMemberKey,
                signalType: 'ice',
                data: ev.candidate,
              });
            }
          };

          pc.ontrack = (ev) => {
            if (pcsRef.current.get(fromMemberKey) !== pc) return;
            preferLowDelay(ev.receiver);
            const incoming = ev.streams[0] ?? new MediaStream([ev.track]);
            setRemoteStream(incoming);
          };

          pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
              if (pcsRef.current.get(fromMemberKey) === pc) {
                closePeer(fromMemberKey);
                if (pc.connectionState === 'failed') {
                  setRemoteStream(null);
                }
              }
            }
          };

          await pc.setRemoteDescription(new RTCSessionDescription(data as RTCSessionDescriptionInit));
          if (pcsRef.current.get(fromMemberKey) !== pc) return;
          const pending = pendingIceRef.current.get(fromMemberKey) ?? [];
          pendingIceRef.current.delete(fromMemberKey);
          for (const cand of pending) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
          if (pcsRef.current.get(fromMemberKey) !== pc) return;
          const answer = await pc.createAnswer();
          if (pcsRef.current.get(fromMemberKey) !== pc) return;
          await pc.setLocalDescription(answer);
          if (pcsRef.current.get(fromMemberKey) !== pc) return;
          socket.emit('screenshare:signal', {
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
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }
        } else if (signalType === 'ice') {
          const pc = pcsRef.current.get(fromMemberKey);
          const cand = data as RTCIceCandidateInit;
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            const list = pendingIceRef.current.get(fromMemberKey) ?? [];
            list.push(cand);
            pendingIceRef.current.set(fromMemberKey, list);
          }
        }
      } catch {
        // ignore transient screenshare signaling error
      }
    };

    socket.on('screenshare:viewer-joined', onViewerJoined);
    socket.on('screenshare:signal', onSignal);
    return () => {
      socket.off('screenshare:viewer-joined', onViewerJoined);
      socket.off('screenshare:signal', onSignal);
    };
  }, [socket, roomId, screenShare.preset, createOfferForViewer, ensureIceServers, closePeer]);

  // Poll live viewer WebRTC stats when viewing someone else's screen share
  useEffect(() => {
    if (!screenShare.active || isSharer || !onStatsUpdate) return;
    let prevBytes = 0;
    let prevTs = 0;

    const timer = setInterval(async () => {
      const pc = pcsRef.current.values().next().value as RTCPeerConnection | undefined;
      if (!pc || !['connected', 'completed'].includes(pc.iceConnectionState)) return;
      try {
        const stats = await pc.getStats();
        let fps = 0;
        let width = 0;
        let height = 0;
        let packetsLost = 0;
        let jitterMs = 0;
        let rttMs = 0;
        let bitrateKbps = 0;

        stats.forEach((report) => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') {
            fps = Math.round(Number(report.framesPerSecond ?? 0));
            width = Number(report.frameWidth ?? 0);
            height = Number(report.frameHeight ?? 0);
            packetsLost = Number(report.packetsLost ?? 0);
            jitterMs = Number(((report.jitter ?? 0) * 1000).toFixed(1));
            const bytes = Number(report.bytesReceived ?? 0);
            const ts = Number(report.timestamp ?? 0);
            if (prevTs > 0 && ts > prevTs && bytes >= prevBytes) {
              bitrateKbps = Math.round(((bytes - prevBytes) * 8) / (ts - prevTs));
            }
            prevBytes = bytes;
            prevTs = ts;
          } else if (report.type === 'candidate-pair' && report.nominated) {
            rttMs = Math.round(Number(report.currentRoundTripTime ?? 0) * 1000);
          }
        });

        onStatsUpdate({ fps, bitrateKbps, width, height, rttMs, jitterMs, packetsLost });
      } catch {
        // ignore stats failures
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [screenShare.active, isSharer, onStatsUpdate]);

  useEffect(() => {
    return () => {
      if (isSharerRef.current && roomId) {
        socket.emit('screenshare:stop', { roomId });
      }
      stopLocalCapture();
      closeAllPeers();
    };
  }, [stopLocalCapture, closeAllPeers, roomId, socket]);

  return {
    activeStream: isSharer ? localStream : remoteStream,
    isSharer,
    shareError,
    startScreenShare,
    stopScreenShare,
  };
}
