import { nextQuality, preferLowDelay, type Quality } from '../lib/streamQuality.js';
import { useT } from '../i18n/translations.js';
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  AlertTriangle,
  CornerDownLeft,
  Globe,
  Keyboard,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { NekoStatus, WebRtcStatsSnapshot } from '@fauve/shared';
import { api } from '../lib/api.js';
import { computeContentRect } from '../lib/contentRect.js';
import { domKeyToX11Keysym } from '../lib/x11Keysym.js';

export type BrowserQuickAction = 'back' | 'forward' | 'reload' | 'newTab' | 'nextTab' | 'closeTab';

export interface NekoViewportHandle {
  navigateToUrl: (rawUrl: string) => Promise<void>;
  sendText: (text: string, pressEnter?: boolean) => void;
  triggerBrowserAction: (action: BrowserQuickAction) => void;
  reconnect: () => void;
}

interface Props {
  ref?: React.Ref<NekoViewportHandle>;
  quality: Quality;
  onQuality: (value: boolean | null) => void;
  roomId: string;
  isHost: boolean;
  canControl: boolean;
  interactive: boolean;
  nekoStatus: NekoStatus;
  volume: number;
  muted: boolean;
  hideAddressBar?: boolean;
  floatingAddressBarOpen?: boolean;
  onCloseFloatingAddressBar?: () => void;
  mobileKeyboardOpen?: boolean;
  onCloseMobileKeyboard?: () => void;
  onMediaDimensions: (w: number, h: number) => void;
  onNavigateUrl: (url: string) => Promise<string>;
  onStopSession: () => Promise<void>;
  onStatsUpdate?: (stats: WebRtcStatsSnapshot | null) => void;
  onSyncNekoStatus?: (status: NekoStatus) => void;
}

const MODIFIER_KEYSYMS = new Set<number>([
  0xffe1, // ShiftLeft
  0xffe2, // ShiftRight
  0xffe3, // ControlLeft
  0xffe4, // ControlRight
  0xffe9, // AltLeft
  0xffea, // AltRight
  0xffeb, // MetaLeft
  0xffec, // MetaRight
]);

const HOLDABLE_KEY_NAMES = new Set<string>([
  'Shift',
  'ShiftLeft',
  'ShiftRight',
  'Control',
  'ControlLeft',
  'ControlRight',
  'Alt',
  'AltLeft',
  'AltRight',
  'Meta',
  'MetaLeft',
  'MetaRight',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'Tab',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasNonAsciiChar(value: string): boolean {
  for (const ch of value) {
    if ((ch.codePointAt(0) ?? 0) >= 0x80) return true;
  }
  return false;
}

function isPrintableAsciiKey(e: React.KeyboardEvent<HTMLElement>): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key.length !== 1) return false;
  const cp = e.key.codePointAt(0) ?? 0;
  return cp >= 0x20 && cp <= 0x7e;
}

export function NekoViewport({
  ref,
  quality,
  onQuality,
  roomId,
  isHost,
  canControl,
  interactive,
  nekoStatus,
  volume,
  muted,
  hideAddressBar = false,
  floatingAddressBarOpen = false,
  onCloseFloatingAddressBar,
  mobileKeyboardOpen = false,
  onCloseMobileKeyboard,
  onMediaDimensions,
  onNavigateUrl,
  onStopSession,
  onStatsUpdate,
  onSyncNekoStatus,
}: Props) {
  const [profiles, setProfiles] = useState(false);
  const [automaticLight, setAutomaticLight] = useState(false);
  const light = quality === 'auto' ? automaticLight : quality === 'mobile';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const lastMoveTsRef = useRef<number>(0);
  const lastTouchTsRef = useRef<number>(0);
  const touchScrollAccumYRef = useRef<number>(0);
  const wheelAccumYRef = useRef<number>(0);
  const wheelAccumXRef = useRef<number>(0);
  const heldKeysymsRef = useRef<Map<string, number>>(new Map());
  const heldMouseButtonsRef = useRef<Set<number>>(new Set());
  const inputQueueRef = useRef<Promise<void>>(Promise.resolve());
  const prevCanControlRef = useRef<boolean>(canControl);
  const connectedAsControllerRef = useRef<boolean>(false);
  const prevNekoActiveRef = useRef<boolean>(nekoStatus.active);
  const nekoActiveRef = useRef<boolean>(nekoStatus.active);
  nekoActiveRef.current = nekoStatus.active;
  const myNekoSessionIdRef = useRef<string | null>(null);
  const hasNekoControlRef = useRef<boolean>(false);
  const lastCompositionRef = useRef<{ text: string; ts: number } | null>(null);
  const iceDisconnectTimerRef = useRef<number | null>(null);
  const activeBumpRef = useRef<number>(0);
  const authRetryCountRef = useRef<number>(0);

  // Mobile touch gesture tracking
  const touchStateRef = useRef<{
    startX: number;
    startY: number;
    lastY: number;
    startTime: number;
    scrolled: boolean;
  } | null>(null);

  const [urlInput, setUrlInput] = useState(nekoStatus.currentUrl || 'https://www.youtube.com');
  const [kbInput, setKbInput] = useState('');
  const [connState, setConnState] = useState<'idle' | 'connecting' | 'connected' | 'waiting' | 'demo' | 'error'>('idle');
  const [iceState, setIceState] = useState<'idle' | 'connecting' | 'connected' | 'failed'>('idle');
  const [hasVideoTrack, setHasVideoTrack] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);
  const [screenSize, setScreenSize] = useState<{ width: number; height: number }>({
    width: 1280,
    height: 720,
  });
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [floatingUrlError, setFloatingUrlError] = useState<string | null>(null);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const { lang, t } = useT();
  const [demoSlide, setDemoSlide] = useState(1);

  const connStateRef = useRef(connState);
  connStateRef.current = connState;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const nekoPortRef = useRef<number | null>(nekoStatus.port ?? null);
  nekoPortRef.current = nekoStatus.port ?? null;
  const formatPortHint = (port: number | null | undefined) =>
    port ? `UDP/TCP ${port}` : 'UDP/TCP 52000–52003';

  const teardownConnection = useCallback(() => {
    if (iceDisconnectTimerRef.current !== null) {
      window.clearTimeout(iceDisconnectTimerRef.current);
      iceDisconnectTimerRef.current = null;
    }
    connectedAsControllerRef.current = false;
    hasNekoControlRef.current = false;
    myNekoSessionIdRef.current = null;

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        for (const keysym of Array.from(heldKeysymsRef.current.values())) {
          ws.send(JSON.stringify({ event: 'control/keyup', payload: { keysym } }));
        }
        for (const code of Array.from(heldMouseButtonsRef.current.values())) {
          ws.send(JSON.stringify({ event: 'control/buttonup', payload: { code } }));
        }
      }
      ws.close();
    }
    heldKeysymsRef.current.clear();
    heldMouseButtonsRef.current.clear();

    const pc = pcRef.current;
    pcRef.current = null;
    if (pc) {
      pc.oniceconnectionstatechange = null;
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.close();
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    onStatsUpdate?.(null);
  }, [onStatsUpdate]);

  useEffect(() => {
    const prevActive = prevNekoActiveRef.current;
    prevNekoActiveRef.current = nekoStatus.active;
    if (!prevActive && nekoStatus.active) {
      activeBumpRef.current += 1;
      authRetryCountRef.current = 0;
      setStatusMessage('');
      setReconnectNonce((n) => n + 1);
    } else if (prevActive && !nekoStatus.active) {
      teardownConnection();
      setConnState(nekoStatus.mode === 'demo' ? 'demo' : 'waiting');
      setIceState('idle');
      setHasVideoTrack(false);
      setStatusMessage('');
    }
  }, [nekoStatus.active, nekoStatus.mode, teardownConnection]);

  useEffect(() => {
    if (!floatingAddressBarOpen) {
      setFloatingUrlError(null);
    }
  }, [floatingAddressBarOpen]);

  useEffect(() => {
    setUrlInput(nekoStatus.currentUrl);
  }, [nekoStatus.currentUrl]);

  useEffect(() => {
    onMediaDimensions(screenSize.width, screenSize.height);
  }, [onMediaDimensions, screenSize.width, screenSize.height]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const effectiveMuted = muted || autoplayMuted;
    el.volume = effectiveMuted ? 0 : volume;
    el.muted = effectiveMuted;
  }, [volume, muted, autoplayMuted]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!profiles || iceState !== 'connected' || ws?.readyState !== WebSocket.OPEN) {
      onQuality(null);
      return;
    }
    ws.send(JSON.stringify({
      event: 'signal/video',
      payload: { selector: { type: 'exact', id: light ? 'mobile' : 'main' }, auto: false },
    }));
    onQuality(light);
  }, [profiles, iceState, light, onQuality]);

  // Poll live WebRTC stats every 2s for telemetry / Slide 7 benchmark
  useEffect(() => {
    if (!onStatsUpdate) return;
    let windowState = { light: false, bad: 0, good: 0 };
    let previous: { lost: number; received: number } | undefined;
    let prevBytes = 0;
    let prevTs = 0;

    const timer = setInterval(async () => {
      const pc = pcRef.current;
      if (!pc || !['connected', 'completed'].includes(pc.iceConnectionState)) return;
      try {
        const stats = await pc.getStats();
        let fps = 0;
        let width = 0;
        let height = 0;
        let packetsLost = 0;
        let received = 0;
        let jitterMs = 0;
        let rttMs = 0;
        let bitrateKbps = 0;

        stats.forEach((report) => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') {
            fps = Math.round(Number(report.framesPerSecond ?? 0));
            width = Number(report.frameWidth ?? 0);
            height = Number(report.frameHeight ?? 0);
            received = Number(report.packetsReceived ?? 0);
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

        if (pc !== pcRef.current) return;
        if (previous && received > previous.received) {
          const lost = Math.max(0, packetsLost - previous.lost);
          windowState = nextQuality(windowState, lost / (lost + received - previous.received), jitterMs, rttMs);
          setAutomaticLight(windowState.light);
        }
        previous = { lost: packetsLost, received };
        onStatsUpdate({ fps, bitrateKbps, width, height, rttMs, jitterMs, packetsLost });
      } catch {
        // ignore getStats errors
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [onStatsUpdate, reconnectNonce]);

  // Claim or release Neko host control whenever Fauve canControl changes while connected
  useEffect(() => {
    const prev = prevCanControlRef.current;
    prevCanControlRef.current = canControl;

    // Reconnect WS when promoted from viewer to controller so Neko authenticates with admin password
    if (canControl && connState === 'connected' && (!prev || !connectedAsControllerRef.current)) {
      setReconnectNonce((n) => n + 1);
      return;
    }

    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || connState !== 'connected') return;
    if (canControl) {
      ws.send(JSON.stringify({ event: 'control/request' }));
      hasNekoControlRef.current = true;
    } else {
      for (const keysym of Array.from(heldKeysymsRef.current.values())) {
        ws.send(JSON.stringify({ event: 'control/keyup', payload: { keysym } }));
      }
      for (const code of Array.from(heldMouseButtonsRef.current.values())) {
        ws.send(JSON.stringify({ event: 'control/buttonup', payload: { code } }));
      }
      heldKeysymsRef.current.clear();
      heldMouseButtonsRef.current.clear();
      hasNekoControlRef.current = false;
      ws.send(JSON.stringify({ event: 'control/release' }));
      if (connectedAsControllerRef.current) {
        connectedAsControllerRef.current = false;
        setReconnectNonce((n) => n + 1);
      }
    }
  }, [canControl, connState]);

  // Release any held X11 keys & mouse buttons on window blur / mouseup outside surface / tab hide
  useEffect(() => {
    const releaseAll = () => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        for (const keysym of Array.from(heldKeysymsRef.current.values())) {
          ws.send(JSON.stringify({ event: 'control/keyup', payload: { keysym } }));
        }
        for (const code of Array.from(heldMouseButtonsRef.current)) {
          ws.send(JSON.stringify({ event: 'control/buttonup', payload: { code } }));
        }
      }
      heldKeysymsRef.current.clear();
      heldMouseButtonsRef.current.clear();
    };
    const onWindowMouseUp = (e: MouseEvent) => {
      if (heldMouseButtonsRef.current.size === 0) return;
      const code = e.button === 0 ? 1 : e.button === 1 ? 2 : 3;
      if (!heldMouseButtonsRef.current.has(code)) return;
      heldMouseButtonsRef.current.delete(code);
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && canControlRef.current) {
        ws.send(JSON.stringify({ event: 'control/buttonup', payload: { code } }));
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) releaseAll();
    };
    window.addEventListener('blur', releaseAll);
    window.addEventListener('mouseup', onWindowMouseUp);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', releaseAll);
      window.removeEventListener('mouseup', onWindowMouseUp);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const connectNeko = async () => {
      try {
        setConnState('connecting');
        setIceState('idle');
        setHasVideoTrack(false);
        setAutoplayMuted(false);

        const bumpAtStart = activeBumpRef.current;
        const [info, iceRes] = await Promise.all([
          api.getNekoSession(roomId),
          api.getIceServers().catch(() => ({
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] as RTCIceServer[],
          })),
        ]);
        if (cancelled) return;
        const resolvedIceServers =
          iceRes.iceServers.length > 0
            ? iceRes.iceServers
            : [{ urls: 'stun:stun.l.google.com:19302' }];

        if (info.mode === 'demo') {
          setConnState('demo');
          setStatusMessage('');
          return;
        }

        if (!info.active || !info.wsPath) {
          onSyncNekoStatus?.(info.status);
          if (activeBumpRef.current !== bumpAtStart) {
            setReconnectNonce((n) => n + 1);
            return;
          }
          setConnState('waiting');
          setStatusMessage(
            lang === 'vi'
              ? 'Chủ phòng chưa khởi động trình duyệt chung. Sẽ tự động kết nối ngay khi sẵn sàng...'
              : 'Waiting for the host to start the shared browser. Will connect automatically...'
          );
          return;
        }

        const activePort = info.status?.port ?? nekoPortRef.current;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${window.location.host}${info.wsPath}`);
        wsRef.current = ws;

        const pendingIce: RTCIceCandidateInit[] = [];
        let remoteSet = false;
        myNekoSessionIdRef.current = null;
        hasNekoControlRef.current = false;

        ws.onopen = () => {
          if (cancelled || wsRef.current !== ws) return;
          authRetryCountRef.current = 0;
          setConnState('connected');
          setIceState('connecting');
          setStatusMessage('Đang thiết lập kết nối WebRTC tới trình duyệt...');
          ws.send(JSON.stringify({ event: 'signal/request', payload: { video: {}, audio: {} } }));
          connectedAsControllerRef.current = Boolean(info.canControl);
          if (info.canControl) {
            ws.send(JSON.stringify({ event: 'control/request' }));
            hasNekoControlRef.current = true;
          }
        };

        ws.onmessage = async (ev) => {
          try {
            const raw = typeof ev.data === 'string' ? ev.data : await (ev.data as Blob).text();
            if (cancelled || wsRef.current !== ws) return;
            const msg = JSON.parse(raw) as { event?: string; payload?: Record<string, unknown> };
            if (msg.event === 'fauve:neko-demo') {
              setConnState('demo');
              setStatusMessage(String(msg.payload?.message ?? ''));
              return;
            }

            if (msg.event === 'system/init') {
              const ids = (msg.payload?.webrtc as { videos?: string[] } | undefined)?.videos;
              setProfiles(Boolean(ids?.includes('main') && ids.includes('mobile')));
              if (msg.payload?.session_id) {
                myNekoSessionIdRef.current = String(msg.payload.session_id);
              }
              const ctrl = (msg.payload?.control_host ?? msg.payload?.control) as
                | { has_host?: boolean; host_id?: string }
                | undefined;
              if (ctrl && typeof ctrl.has_host === 'boolean') {
                hasNekoControlRef.current =
                  ctrl.has_host &&
                  Boolean(myNekoSessionIdRef.current) &&
                  ctrl.host_id === myNekoSessionIdRef.current;
              }
            }
            if (msg.event === 'control/host' && msg.payload) {
              const hasHost = Boolean(msg.payload.has_host);
              const hostId = msg.payload.host_id ? String(msg.payload.host_id) : null;
              hasNekoControlRef.current =
                hasHost &&
                (!myNekoSessionIdRef.current || hostId === myNekoSessionIdRef.current);
            }
            if (msg.event === 'system/init' && msg.payload?.screen_size) {
              const ss = msg.payload.screen_size as { width?: number; height?: number };
              if (ss.width && ss.height) {
                setScreenSize({ width: ss.width, height: ss.height });
              }
            }

            if (
              (msg.event === 'signal/provide' || msg.event === 'signal/offer') &&
              msg.payload?.sdp
            ) {
              const mustCreateNewPc =
                msg.event === 'signal/provide' ||
                !pcRef.current ||
                pcRef.current.signalingState === 'closed';

              let pc = pcRef.current;
              if (mustCreateNewPc || !pc) {
                const oldPc = pcRef.current;
                if (oldPc) {
                  oldPc.oniceconnectionstatechange = null;
                  oldPc.ontrack = null;
                  oldPc.onicecandidate = null;
                  oldPc.close();
                }
                const nextPc = new RTCPeerConnection({
                  iceServers: resolvedIceServers,
                });
                pc = nextPc;
                pcRef.current = nextPc;
                remoteSet = false;
                setIceState('connecting');

                nextPc.oniceconnectionstatechange = () => {
                  if (cancelled || pcRef.current !== nextPc) return;
                  const st = nextPc.iceConnectionState;
                  if (st === 'connected' || st === 'completed') {
                    if (iceDisconnectTimerRef.current !== null) {
                      window.clearTimeout(iceDisconnectTimerRef.current);
                      iceDisconnectTimerRef.current = null;
                    }
                    setIceState('connected');
                    setStatusMessage('');
                  } else if (st === 'disconnected') {
                    if (iceDisconnectTimerRef.current === null) {
                      iceDisconnectTimerRef.current = window.setTimeout(() => {
                        iceDisconnectTimerRef.current = null;
                        if (
                          !cancelled &&
                          pcRef.current === nextPc &&
                          nextPc.iceConnectionState === 'disconnected' &&
                          nekoActiveRef.current
                        ) {
                          setIceState('failed');
                          setStatusMessage(
                            `Kết nối WebRTC ICE bị gián đoạn (kiểm tra cổng ${formatPortHint(activePort ?? nekoPortRef.current)} trên Oracle Cloud VCN Security List).`
                          );
                        }
                      }, 5000);
                    }
                  } else if (st === 'failed') {
                    if (iceDisconnectTimerRef.current !== null) {
                      window.clearTimeout(iceDisconnectTimerRef.current);
                      iceDisconnectTimerRef.current = null;
                    }
                    if (nekoActiveRef.current) {
                      setIceState('failed');
                      setStatusMessage(
                        `Kết nối WebRTC ICE bị chặn (kiểm tra cổng ${formatPortHint(activePort ?? nekoPortRef.current)} trên Oracle Cloud VCN Security List).`
                      );
                    }
                  }
                };

                nextPc.ontrack = (trackEv) => {
                  if (cancelled || pcRef.current !== nextPc) return;
                  preferLowDelay(trackEv.receiver);
                  const videoEl = videoRef.current;
                  if (!videoEl) return;
                  const stream = trackEv.streams[0];
                  if (stream) {
                    if (videoEl.srcObject !== stream) videoEl.srcObject = stream;
                  } else {
                    const mediaStream = (videoEl.srcObject as MediaStream | null) ?? new MediaStream();
                    mediaStream.addTrack(trackEv.track);
                    videoEl.srcObject = mediaStream;
                  }
                  if (trackEv.track.kind === 'video') {
                    setHasVideoTrack(true);
                  }
                  void videoEl.play().catch(async (playErr: unknown) => {
                    if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
                      videoEl.muted = true;
                      setAutoplayMuted(true);
                      await videoEl.play().catch(() => {});
                    }
                  });
                };

                nextPc.onicecandidate = (iceEv) => {
                  if (cancelled || pcRef.current !== nextPc) return;
                  if (iceEv.candidate && ws.readyState === WebSocket.OPEN) {
                    ws.send(
                      JSON.stringify({
                        event: 'signal/candidate',
                        payload: iceEv.candidate,
                      })
                    );
                  }
                };
              }

              await pc.setRemoteDescription({
                type: 'offer',
                sdp: String(msg.payload.sdp),
              });
              remoteSet = true;
              while (pendingIce.length > 0) {
                const c = pendingIce.shift();
                if (c) await pc.addIceCandidate(c).catch(() => {});
              }

              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              if (!cancelled && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    event: 'signal/answer',
                    payload: { sdp: answer.sdp },
                  })
                );
              }
            } else if (msg.event === 'signal/candidate' && msg.payload) {
              const cand = msg.payload as RTCIceCandidateInit;
              if (pcRef.current && remoteSet) {
                await pcRef.current.addIceCandidate(cand).catch(() => {});
              } else {
                pendingIce.push(cand);
              }
            }
          } catch {
            // ignore malformed signaling packet
          }
        };

        ws.onerror = () => {
          if (!cancelled && wsRef.current === ws && nekoActiveRef.current) {
            setConnState('error');
            setIceState('failed');
            setStatusMessage('Không thể kết nối tới Neko container qua proxy.');
          }
        };

        ws.onclose = (ev) => {
          if (cancelled || wsRef.current !== ws) return;
          if (ev.code === 4403 && nekoActiveRef.current && authRetryCountRef.current < 2) {
            authRetryCountRef.current += 1;
            setReconnectNonce((n) => n + 1);
            return;
          }
          if (nekoActiveRef.current) {
            setIceState((prev) =>
              prev === 'connected' || prev === 'connecting' ? 'failed' : prev
            );
          }
        };
      } catch (err: unknown) {
        if (!cancelled) {
          setConnState('error');
          setStatusMessage(err instanceof Error ? err.message : 'Lỗi kết nối Neko.');
        }
      }
    };

    setProfiles(false);
    setAutomaticLight(false);
    void connectNeko();

    return () => {
      cancelled = true;
      teardownConnection();
    };
  }, [roomId, reconnectNonce, teardownConnection]);

  const sendRawWs = (event: string, payload?: Record<string, unknown>) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload ? { event, payload } : { event }));
    }
  };

  const sendControlEvent = (event: string, payload?: Record<string, unknown>) => {
    if (!interactiveRef.current || !canControlRef.current) return;
    sendRawWs(event, payload);
  };

  const enqueueInput = (task: () => Promise<void> | void) => {
    inputQueueRef.current = inputQueueRef.current
      .then(async () => {
        if (connStateRef.current !== 'connected' || !canControlRef.current) return;
        await task();
      })
      .catch(() => {});
  };

  const releaseModifierKeys = async (): Promise<boolean> => {
    let released = false;
    for (const [keyId, mod] of Array.from(heldKeysymsRef.current.entries())) {
      if (MODIFIER_KEYSYMS.has(mod)) {
        sendRawWs('control/keyup', { keysym: mod });
        heldKeysymsRef.current.delete(keyId);
        released = true;
      }
    }
    if (released) {
      await sleep(12);
    }
    return released;
  };

  const releaseAllHeldKeys = () => {
    for (const keysym of Array.from(heldKeysymsRef.current.values())) {
      sendRawWs('control/keyup', { keysym });
    }
    heldKeysymsRef.current.clear();
  };

  const sendAtomicTap = (keysym: number) => {
    enqueueInput(async () => {
      if (!interactiveRef.current) return;
      for (const [kId, kSym] of Array.from(heldKeysymsRef.current.entries())) {
        if (kSym === keysym) {
          sendRawWs('control/keyup', { keysym });
          heldKeysymsRef.current.delete(kId);
          await sleep(6);
        }
      }
      sendRawWs('control/keydown', { keysym });
      await sleep(8);
      sendRawWs('control/keyup', { keysym });
      await sleep(4);
    });
  };

  const sendQueuedPaste = (rawText: string) => {
    const text = rawText.normalize('NFC');
    if (!text) return;
    enqueueInput(async () => {
      if (!interactiveRef.current) return;
      await releaseModifierKeys();
      sendRawWs('control/paste', { text });
      await sleep(40);
    });
  };

  const mapPointerToScreen = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    const box = surface.getBoundingClientRect();
    const content = computeContentRect(
      box.width,
      box.height,
      screenSize.width,
      screenSize.height
    );
    if (content.width <= 0 || content.height <= 0) return null;
    const relX = (clientX - box.left - content.x) / content.width;
    const relY = (clientY - box.top - content.y) / content.height;
    return {
      x: Math.min(screenSize.width, Math.max(0, Math.round(relX * screenSize.width))),
      y: Math.min(screenSize.height, Math.max(0, Math.round(relY * screenSize.height))),
    };
  };

  const navigateInternal = async (rawUrl: string) => {
    if (!canControlRef.current) return;
    const normalizedUrl = await onNavigateUrl(rawUrl);
    setUrlInput(normalizedUrl);
    if (
      canControlRef.current &&
      connStateRef.current === 'connected' &&
      wsRef.current?.readyState === WebSocket.OPEN
    ) {
      enqueueInput(async () => {
        if (!hasNekoControlRef.current) {
          sendRawWs('control/request');
          hasNekoControlRef.current = true;
        }
        await sleep(50);
        await releaseModifierKeys();
        // Ctrl+L to focus Chromium's address bar
        sendRawWs('control/keydown', { keysym: 0xffe3 });
        sendRawWs('control/keydown', { keysym: 0x006c });
        await sleep(10);
        sendRawWs('control/keyup', { keysym: 0x006c });
        sendRawWs('control/keyup', { keysym: 0xffe3 });
        await sleep(120);
        sendRawWs('control/paste', { text: normalizedUrl });
        await sleep(120);
        sendRawWs('control/keydown', { keysym: 0xff0d });
        await sleep(10);
        sendRawWs('control/keyup', { keysym: 0xff0d });
        if (Date.now() - lastTouchTsRef.current > 700) {
          (imeInputRef.current ?? surfaceRef.current)?.focus();
        }
      });
    }
  };

  const sendTextInternal = (text: string, pressEnter = false) => {
    if (!canControl || connState !== 'connected' || wsRef.current?.readyState !== WebSocket.OPEN) {
      return;
    }
    const normalized = text ? text.normalize('NFC') : '';
    enqueueInput(async () => {
      if (!hasNekoControlRef.current) {
        sendRawWs('control/request');
        hasNekoControlRef.current = true;
      }
      await sleep(40);
      await releaseModifierKeys();
      if (normalized) {
        sendRawWs('control/paste', { text: normalized });
        await sleep(100);
      }
      if (pressEnter) {
        sendRawWs('control/keydown', { keysym: 0xff0d });
        await sleep(10);
        sendRawWs('control/keyup', { keysym: 0xff0d });
      }
    });
  };

  const triggerBrowserActionInternal = (action: BrowserQuickAction) => {
    if (!canControl || connState !== 'connected' || wsRef.current?.readyState !== WebSocket.OPEN) {
      return;
    }
    const combos: Record<BrowserQuickAction, { mod: number; key: number }> = {
      newTab: { mod: 0xffe3, key: 0x0074 }, // Ctrl+T
      nextTab: { mod: 0xffe3, key: 0xff09 }, // Ctrl+Tab
      closeTab: { mod: 0xffe3, key: 0x0077 }, // Ctrl+W
      back: { mod: 0xffe9, key: 0xff51 }, // Alt+Left
      forward: { mod: 0xffe9, key: 0xff53 }, // Alt+Right
      reload: { mod: 0xffe3, key: 0x0072 }, // Ctrl+R
    };
    const { mod, key } = combos[action];
    enqueueInput(async () => {
      if (!hasNekoControlRef.current) {
        sendRawWs('control/request');
        hasNekoControlRef.current = true;
      }
      await sleep(40);
      await releaseModifierKeys();
      sendRawWs('control/keydown', { keysym: mod });
      sendRawWs('control/keydown', { keysym: key });
      await sleep(15);
      sendRawWs('control/keyup', { keysym: key });
      sendRawWs('control/keyup', { keysym: mod });
    });
  };

  useImperativeHandle(ref, () => ({
    navigateToUrl: navigateInternal,
    sendText: sendTextInternal,
    triggerBrowserAction: triggerBrowserActionInternal,
    reconnect: () => setReconnectNonce((n) => n + 1),
  }));

  const handleSubmitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setFloatingUrlError(null);
    try {
      await navigateInternal(urlInput);
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.scrollTo(0, 0);
      onCloseFloatingAddressBar?.();
    } catch (err: unknown) {
      setFloatingUrlError(err instanceof Error ? err.message : 'URL bị từ chối.');
    }
  };

  const handleSubmitMobileKb = (e: React.FormEvent, pressEnter: boolean) => {
    e.preventDefault();
    if (!kbInput && !pressEnter) return;
    sendTextInternal(kbInput, pressEnter);
    setKbInput('');
    if (pressEnter) {
      (document.activeElement as HTMLElement | null)?.blur?.();
      window.scrollTo(0, 0);
    }
  };

  const handleUnmuteBrowser = async () => {
    const el = videoRef.current;
    setAutoplayMuted(false);
    if (el) {
      el.muted = muted;
      el.volume = muted ? 0 : volume;
      await el.play().catch(() => {});
    }
  };

  const handleSurfaceKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (connState !== 'connected' || !interactive || !canControl) return;
    if (!hasNekoControlRef.current) {
      sendRawWs('control/request');
      hasNekoControlRef.current = true;
    }
    if (
      composingRef.current ||
      e.nativeEvent.isComposing ||
      e.key === 'Process' ||
      e.keyCode === 229
    ) {
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return;

    // Non-ASCII characters (e.g. Vietnamese accented chars from XKey/OpenKey/EVKey/UniKey)
    // cannot be reliably typed via X11 US keysyms, so paste them cleanly via control/paste.
    if (hasNonAsciiChar(e.key)) {
      e.preventDefault();
      if (imeInputRef.current) imeInputRef.current.value = '';
      sendQueuedPaste(e.key);
      return;
    }

    const keysym = domKeyToX11Keysym(e);
    if (keysym === null) return;
    e.preventDefault();

    const isAtomic =
      e.key === 'Backspace' ||
      e.key === 'Delete' ||
      e.key === 'Enter' ||
      e.key === 'Escape' ||
      isPrintableAsciiKey(e);

    if (isAtomic) {
      sendAtomicTap(keysym);
      return;
    }

    // Holdable keys (modifiers, arrows, navigation, or Ctrl/Alt/Meta shortcuts)
    if (HOLDABLE_KEY_NAMES.has(e.key) || HOLDABLE_KEY_NAMES.has(e.code) || e.ctrlKey || e.metaKey || e.altKey) {
      const keyId = e.code || String(keysym);
      enqueueInput(() => {
        if (!interactiveRef.current) return;
        if (heldKeysymsRef.current.has(keyId)) return;
        heldKeysymsRef.current.set(keyId, keysym);
        sendRawWs('control/keydown', { keysym });
      });
      return;
    }

    sendAtomicTap(keysym);
  };

  const handleSurfaceKeyUp = (e: React.KeyboardEvent<HTMLElement>) => {
    if (connState !== 'connected' || !interactive || !canControl) return;
    if (
      composingRef.current ||
      e.nativeEvent.isComposing ||
      e.key === 'Process' ||
      e.keyCode === 229
    ) {
      return;
    }
    const keyId = e.code || String(domKeyToX11Keysym(e) ?? '');
    const heldKeysym = keyId ? heldKeysymsRef.current.get(keyId) : undefined;
    if (heldKeysym !== undefined) {
      e.preventDefault();
      enqueueInput(() => {
        const sym = heldKeysymsRef.current.get(keyId);
        if (sym === undefined) return;
        heldKeysymsRef.current.delete(keyId);
        sendRawWs('control/keyup', { keysym: sym });
      });
      return;
    }

    if (hasNonAsciiChar(e.key)) {
      e.preventDefault();
      return;
    }
    const keysym = domKeyToX11Keysym(e);
    if (keysym === null) return;
    e.preventDefault();
  };

  return (
    <div className="relative flex h-full w-full flex-col bg-black">
      {/* Inline Address Bar (normal mode when not hidden) */}
      {!hideAddressBar && (
        <div className="apple-glass-clear z-10 flex items-center gap-2 border-x-0 border-t-0 px-3 py-2 text-xs shadow-none">
          <div className="flex items-center gap-1.5 text-[var(--media-green)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span className="hidden font-mono text-[11px] sm:inline">
              {nekoStatus.profileDiskKey ?? 'profile'}
            </span>
          </div>

          <form onSubmit={handleSubmitUrl} className="flex flex-1 items-center gap-1.5">
            <div className="relative flex-1">
              <Globe className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--media-label-2)]" />
              <input
                type="text"
                value={urlInput}
                disabled={!canControl}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="Nhập địa chỉ web hoặc từ khóa tìm kiếm..."
                className="w-full rounded-lg border border-[var(--glass-clear-border)] bg-[var(--media-fill)] py-1.5 pl-8 pr-3 text-xs text-[var(--media-label)] placeholder:text-[var(--media-label-2)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
              />
            </div>
            {canControl ? (
              <button
                type="submit"
                className="hud-btn hud-btn-label hud-btn-prominent text-xs"
              >
                Đi tới
              </button>
            ) : (
              <span className="flex items-center gap-1 rounded-full bg-[var(--media-fill)] px-2.5 py-1.5 text-[11px] text-[var(--media-label-2)]">
                <Lock className="h-3 w-3" /> Chỉ xem
              </span>
            )}
          </form>

          {isHost && (
            <button
              type="button"
              onClick={() => void onStopSession()}
              title="Dừng container trình duyệt (giữ nguyên hồ sơ trên đĩa)"
              className="hud-btn hud-btn-label hud-btn-danger text-[11px]"
            >
              <Square className="h-3 w-3" />
              <span className="hidden sm:inline">Dừng browser</span>
            </button>
          )}
        </div>
      )}

      {/* Browser Render Surface */}
      <div
        ref={surfaceRef}
        tabIndex={interactive && canControl ? 0 : -1}
        style={{
          touchAction: interactive && canControl ? 'pinch-zoom' : 'auto',
        }}
        className="relative flex flex-1 items-center justify-center overflow-hidden bg-black outline-none"
        onMouseMove={(e) => {
          if (connState !== 'connected' || !interactive || !canControl || !hasNekoControlRef.current) return;
          if (Date.now() - lastTouchTsRef.current < 700) return;
          const now = performance.now();
          if (now - lastMoveTsRef.current < 16) return;
          lastMoveTsRef.current = now;
          const pt = mapPointerToScreen(e.clientX, e.clientY);
          if (pt) sendControlEvent('control/move', pt);
        }}
        onMouseDown={(e) => {
          if (connState !== 'connected' || !interactive || !canControl) return;
          if (Date.now() - lastTouchTsRef.current < 700) return;
          if (imeInputRef.current) {
            imeInputRef.current.focus({ preventScroll: true });
          } else {
            e.currentTarget.focus();
          }
          if (!hasNekoControlRef.current) {
            sendRawWs('control/request');
            hasNekoControlRef.current = true;
          }
          const pt = mapPointerToScreen(e.clientX, e.clientY);
          if (pt) sendControlEvent('control/move', pt);
          const code = e.button === 0 ? 1 : e.button === 1 ? 2 : 3;
          heldMouseButtonsRef.current.add(code);
          sendControlEvent('control/buttondown', { code });
        }}
        onMouseUp={(e) => {
          if (connState !== 'connected' || !interactive || !canControl) return;
          if (Date.now() - lastTouchTsRef.current < 700) return;
          const code = e.button === 0 ? 1 : e.button === 1 ? 2 : 3;
          heldMouseButtonsRef.current.delete(code);
          sendControlEvent('control/buttonup', { code });
        }}
        onContextMenu={(e) => {
          if (connState === 'connected' && interactive && canControl) {
            e.preventDefault();
          }
        }}
        onWheel={(e) => {
          if (connState !== 'connected' || !interactive || !canControl) return;
          if (e.cancelable) e.preventDefault();
          if (!hasNekoControlRef.current) {
            sendRawWs('control/request');
            hasNekoControlRef.current = true;
          }
          const scale = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
          wheelAccumXRef.current += e.deltaX * scale;
          wheelAccumYRef.current += e.deltaY * scale;
          const WHEEL_STEP_PX = 40;
          const rawDx = Math.trunc(wheelAccumXRef.current / WHEEL_STEP_PX);
          const rawDy = Math.trunc(wheelAccumYRef.current / WHEEL_STEP_PX);
          if (rawDx === 0 && rawDy === 0) return;
          wheelAccumXRef.current -= rawDx * WHEEL_STEP_PX;
          wheelAccumYRef.current -= rawDy * WHEEL_STEP_PX;
          const dx = Math.max(-4, Math.min(4, rawDx));
          const dy = Math.max(-4, Math.min(4, rawDy));
          if (dx !== 0 || dy !== 0) {
            sendControlEvent('control/scroll', {
              delta_x: dx,
              delta_y: dy,
              control_key: e.ctrlKey,
            });
          }
        }}
        onTouchStart={(e) => {
          lastTouchTsRef.current = Date.now();
          touchScrollAccumYRef.current = 0;
          if (connState !== 'connected' || !interactive || !canControl) return;
          if (e.touches.length !== 1) return;
          if (!hasNekoControlRef.current) {
            sendRawWs('control/request');
            hasNekoControlRef.current = true;
          }
          const t = e.touches[0];
          touchStateRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            lastY: t.clientY,
            startTime: Date.now(),
            scrolled: false,
          };
          const pt = mapPointerToScreen(t.clientX, t.clientY);
          if (pt) sendControlEvent('control/move', pt);
        }}
        onTouchMove={(e) => {
          lastTouchTsRef.current = Date.now();
          if (connState !== 'connected' || !interactive || !canControl) return;
          const state = touchStateRef.current;
          if (!state || e.touches.length !== 1) return;
          const t = e.touches[0];
          const dy = t.clientY - state.lastY;
          const totalMoved = Math.hypot(t.clientX - state.startX, t.clientY - state.startY);
          if (totalMoved > 8) {
            state.scrolled = true;
            touchScrollAccumYRef.current += dy;
            const TOUCH_STEP_PX = 28;
            if (Math.abs(touchScrollAccumYRef.current) >= TOUCH_STEP_PX) {
              const notches = Math.trunc(touchScrollAccumYRef.current / TOUCH_STEP_PX);
              touchScrollAccumYRef.current -= notches * TOUCH_STEP_PX;
              const clamped = Math.max(-3, Math.min(3, notches));
              if (clamped !== 0) {
                sendControlEvent('control/scroll', {
                  delta_x: 0,
                  delta_y: clamped,
                  control_key: false,
                });
              }
            }
          }
          state.lastY = t.clientY;
        }}
        onTouchEnd={(e) => {
          lastTouchTsRef.current = Date.now();
          touchScrollAccumYRef.current = 0;
          if (connState !== 'connected' || !interactive || !canControl) return;
          const state = touchStateRef.current;
          touchStateRef.current = null;
          if (!state) return;
          const elapsed = Date.now() - state.startTime;
          if (!state.scrolled && elapsed < 500) {
            const touch = e.changedTouches[0];
            const pt = touch ? mapPointerToScreen(touch.clientX, touch.clientY) : null;
            enqueueInput(async () => {
              if (!interactiveRef.current) return;
              if (!hasNekoControlRef.current) {
                sendRawWs('control/request');
                hasNekoControlRef.current = true;
              }
              if (pt) sendRawWs('control/move', pt);
              await sleep(18);
              sendRawWs('control/buttondown', { code: 1 });
              await sleep(40);
              sendRawWs('control/buttonup', { code: 1 });
            });
          }
        }}
        onTouchCancel={() => {
          touchStateRef.current = null;
          touchScrollAccumYRef.current = 0;
        }}
        onKeyDown={(e) => {
          if (e.target === imeInputRef.current) return;
          handleSurfaceKeyDown(e);
        }}
        onKeyUp={(e) => {
          if (e.target === imeInputRef.current) return;
          handleSurfaceKeyUp(e);
        }}
        onBlur={() => {
          releaseAllHeldKeys();
        }}
        onPaste={(e) => {
          if (e.target === imeInputRef.current) return;
          if (connState !== 'connected' || !interactive || !canControl) return;
          const text = e.clipboardData.getData('text/plain');
          if (text) {
            e.preventDefault();
            sendQueuedPaste(text);
          }
        }}
      >
        {/* Hidden IME capture textarea for native macOS/Windows Vietnamese IME & OpenKey/EVKey */}
        <textarea
          ref={imeInputRef}
          aria-hidden="true"
          tabIndex={-1}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={handleSurfaceKeyDown}
          onKeyUp={handleSurfaceKeyUp}
          onBlur={() => {
            releaseAllHeldKeys();
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const composed = e.data || e.currentTarget.value;
            e.currentTarget.value = '';
            lastCompositionRef.current = composed ? { text: composed, ts: Date.now() } : null;
            if (composed && connState === 'connected' && interactive && canControl) {
              sendQueuedPaste(composed);
            }
          }}
          onInput={(e) => {
            if (composingRef.current) return;
            const val = e.currentTarget.value;
            if (val) {
              e.currentTarget.value = '';
              const lastComp = lastCompositionRef.current;
              if (lastComp && Date.now() - lastComp.ts < 60 && val === lastComp.text) {
                lastCompositionRef.current = null;
                return;
              }
              if (connState === 'connected' && interactive && canControl) {
                sendQueuedPaste(val);
              }
            }
          }}
          onPaste={(e) => {
            if (connState !== 'connected' || !interactive || !canControl) return;
            const text = e.clipboardData.getData('text/plain');
            if (text) {
              e.preventDefault();
              e.currentTarget.value = '';
              sendQueuedPaste(text);
            }
          }}
          className="pointer-events-none fixed left-0 top-0 h-1 w-1 resize-none opacity-0"
        />
        {connState === 'connected' || connState === 'connecting' ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              // Pointer coordinates use the remote desktop size, even on a downscaled stream.
              className="h-full w-full object-contain"
            />

            {autoplayMuted && (
              <button
                type="button"
                onClick={() => void handleUnmuteBrowser()}
                className="hud-btn hud-btn-label hud-btn-prominent absolute bottom-20 left-4 z-30 text-xs shadow-xl"
              >
                <Volume2 className="h-4 w-4" /> Bật âm thanh trình duyệt
              </button>
            )}

            {iceState === 'connecting' && !hasVideoTrack && (
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-[var(--media-dim)] px-4 text-center">
                <div className="apple-glass-clear flex flex-col items-center gap-2 rounded-[18px] px-5 py-4">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--media-label-2)]" />
                  <p className="text-xs font-medium text-[var(--media-label)]">
                    {statusMessage || 'Đang thiết lập WebRTC tới trình duyệt Neko...'}
                  </p>
                </div>
              </div>
            )}

            {iceState === 'failed' && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[var(--media-dim)] px-6 text-center">
                <div className="apple-glass-clear flex max-w-md flex-col items-center gap-3 rounded-[22px] p-6">
                  <AlertTriangle className="h-7 w-7 text-[var(--media-amber)]" />
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-[var(--media-label)]">
                      Không kết nối được luồng WebRTC trình duyệt
                    </p>
                    <p className="text-xs text-[var(--media-label-2)]">
                      {statusMessage ||
                        `Hãy mở cổng ${formatPortHint(nekoStatus.port)} trong Oracle Cloud Console → VCN → Subnet Security List.`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReconnectNonce((n) => n + 1)}
                    className="hud-btn hud-btn-label hud-btn-prominent text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Thử kết nối lại
                  </button>
                </div>
              </div>
            )}
          </>
        ) : connState === 'waiting' || (connState === 'idle' && nekoStatus.mode !== 'demo') ? (
          <div className="apple-glass-clear flex max-w-md flex-col items-center gap-3 rounded-[22px] px-6 py-5 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--media-amber)]" />
            <p className="text-xs text-[var(--media-label)]">
              {statusMessage ||
                (lang === 'vi'
                  ? 'Đang chờ chủ phòng khởi động trình duyệt chung...'
                  : 'Waiting for the host to start the shared browser...')}
            </p>
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="hud-btn hud-btn-label hud-btn-prominent text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" /> {lang === 'vi' ? 'Thử kết nối lại' : 'Retry'}
            </button>
          </div>
        ) : connState === 'error' ? (
          <div className="apple-glass-clear flex max-w-md flex-col items-center gap-3 rounded-[22px] px-6 py-5 text-center">
            <AlertTriangle className="h-7 w-7 text-[var(--media-red)]" />
            <p className="text-xs text-[var(--media-label)]">{statusMessage}</p>
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="hud-btn hud-btn-label hud-btn-prominent text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Thử kết nối lại
            </button>
          </div>
        ) : (
          <div className="browser-demo flex h-full w-full flex-col justify-between p-6 text-[var(--media-label)]">
            <div className="my-auto flex flex-col items-center text-center">
              <div className="demo-caption">
                <p className="text-sm font-semibold text-[var(--media-amber)]">
                  Demo · {t('sharedBrowserLabel')} · {demoSlide}/3
                </p>
                <h3 className="mt-2 font-bold">
                  {demoSlide === 1 && (lang === 'vi' ? 'Xem web, ảnh và video cùng nhau' : 'Watch and browse together')}
                  {demoSlide === 2 && (lang === 'vi' ? 'Tiếp tục từ phiên duyệt web trước' : 'Resume your previous session')}
                  {demoSlide === 3 && (lang === 'vi' ? 'Dùng laser và bút để góp ý' : 'Point and draw on the page')}
                </h3>
                <p className="mt-2 text-[var(--media-label-2)]">
                  {lang === 'vi' ? 'Đây là bản mô phỏng. Trang web trực tiếp chỉ hiển thị khi kết nối với Neko.' :
                    'This is a demo. Live sites are available when connected to Neko.'}
                </p>
              </div>
              {canControl && interactive && (
                <div className="mt-2 flex items-center gap-2">
                  {[1, 2, 3].map((idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-pressed={demoSlide === idx}
                      onClick={() => setDemoSlide(idx)}
                      className="hud-btn hud-btn-label text-xs"
                    >
                      {t('docPageLabel')} {idx}
                    </button>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}
      </div>

      {/* Floating Fullscreen URL Bar (sibling outside surfaceRef so touch/clicks don't bubble to Neko) */}
      {floatingAddressBarOpen && canControl && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          className="apple-glass-clear absolute inset-x-3 top-14 z-40 mx-auto max-w-xl rounded-[20px] p-2"
        >
          <form onSubmit={handleSubmitUrl} className="flex items-center gap-1.5 text-xs">
            <Globe className="ml-2 h-4 w-4 shrink-0 text-[var(--media-amber)]" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (floatingUrlError) setFloatingUrlError(null);
              }}
              placeholder="Nhập URL hoặc từ khóa..."
              autoFocus
              className="min-h-[36px] flex-1 rounded-[12px] bg-[var(--media-fill)] px-3 py-2 text-[16px] text-[var(--media-label)] placeholder:text-[var(--media-label-2)] hover:bg-[var(--media-fill-hover)] focus:outline-none lg:text-xs"
            />
            <button
              type="submit"
              className="hud-btn hud-btn-label hud-btn-prominent text-xs"
            >
              Đi tới
            </button>
            <button
              type="button"
              aria-label="Đóng thanh URL"
              onClick={() => {
                (document.activeElement as HTMLElement | null)?.blur?.();
                window.scrollTo(0, 0);
                setFloatingUrlError(null);
                onCloseFloatingAddressBar?.();
              }}
              className="hud-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </form>
          {floatingUrlError && (
            <p className="mt-1.5 px-2 text-xs font-medium text-[var(--media-red)]">
              {floatingUrlError}
            </p>
          )}
        </div>
      )}

      {/* Floating Mobile Keyboard input (sibling outside surfaceRef, top-14 so iOS keyboard doesn't cover it) */}
      {mobileKeyboardOpen && canControl && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
          className="apple-glass-clear absolute inset-x-3 top-14 z-40 mx-auto max-w-xl rounded-[20px] p-2"
        >
          <form
            onSubmit={(e) => handleSubmitMobileKb(e, true)}
            className="flex items-center gap-1.5 text-xs"
          >
            <Keyboard className="ml-2 h-4 w-4 shrink-0 text-[var(--media-blue)]" />
            <input
              type="text"
              value={kbInput}
              onChange={(e) => setKbInput(e.target.value)}
              placeholder="Gõ chữ rồi gửi vào trình duyệt (kể cả tiếng Việt)..."
              autoFocus
              className="min-h-[36px] flex-1 rounded-[12px] bg-[var(--media-fill)] px-3 py-2 text-[16px] text-[var(--media-label)] placeholder:text-[var(--media-label-2)] hover:bg-[var(--media-fill-hover)] focus:outline-none lg:text-xs"
            />
            <button
              type="button"
              aria-label="Gửi chữ không bấm Enter"
              onClick={(e) => handleSubmitMobileKb(e, false)}
              title="Gửi chữ không bấm Enter"
              className="hud-btn"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
            <button
              type="submit"
              aria-label="Gửi chữ và Enter"
              title="Gửi chữ + Enter"
              className="hud-btn hud-btn-prominent"
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Đóng bàn phím ảo"
              onClick={() => {
                (document.activeElement as HTMLElement | null)?.blur?.();
                window.scrollTo(0, 0);
                onCloseMobileKeyboard?.();
              }}
              className="hud-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
