import { ThemeToggle } from '../components/ThemeToggle.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CircleAlert,
  Check,
  Copy,
  Languages,
  MoreHorizontal,
  PanelRightOpen,
  PanelRightClose,
  UserPlus,
  Share2,
  WifiOff,
} from 'lucide-react';
import type {
  AnnotationCategory,
  NormalizedPoint,
  QuotaInfo,
  SavedAnnotation,
  StageSourceType,
  Stroke,
  WebRtcStatsSnapshot,
} from '@fauve/shared';
import { api } from '../lib/api.js';
import { getFauveSocket } from '../lib/socket.js';
import {
  cacheAnnotationsForOffline,
  cacheRoomForOffline,
  getCachedAnnotations,
  type CachedAnnotationRecord,
} from '../lib/offlineCache.js';
import { useAuthStore } from '../stores/authStore.js';
import { useRoomStore } from '../stores/roomStore.js';
import type { UploadQueueItem } from '../stores/uploadStore.js';
import { useClockSync } from '../hooks/useClockSync.js';
import { usePWA } from '../hooks/usePWA.js';
import { useRoomCall } from '../hooks/useRoomCall.js';
import { useScreenShare } from '../hooks/useScreenShare.js';
import { useI18nStore, useT } from '../i18n/translations.js';
import { PresenceStack } from '../components/PresenceStack.js';
import { PullDownMenu } from '../components/PullDownMenu.js';
import { confirmDialog } from '../stores/dialogStore.js';
import { inkHexFor } from '../lib/ink.js';
import { StageView } from '../components/StageView.js';
import { RoomDrawer, type RoomTab, type LaserLatencySummary } from '../components/RoomDrawer.js';
import { CallDock } from '../components/CallDock.js';
import { OfflineReviewModal } from '../components/OfflineReviewModal.js';

interface Props {
  roomCode: string;
  onBack: () => void;
  onRequireGuestJoin: (code: string) => void;
}

export function RoomPage({ roomCode, onBack, onRequireGuestJoin }: Props) {
  const { session } = useAuthStore();
  const { isOnline } = usePWA();
  const { t } = useT();
  const toggleLang = useI18nStore((s) => s.toggleLang);
  const {
    snapshot,
    stageMode,
    drawTool,
    drawColor,
    drawWidth,
    lastBroadcastImmediateSeq,
    focusedAnnotation,
    remoteLasers,
    reactions,
    showReactions,
    localHostPreviewAsset,
    setSnapshot,
    setStageMode,
    setDrawTool,
    setDrawColor,
    setDrawWidth,
    setShowReactions,
    setLocalHostPreviewAsset,
    applyStageUpdate,
    applyPlaybackState,
    addLiveStroke,
    popLastOwnStroke,
    removeLiveStroke,
    clearLiveStrokes,
    addAnnotation,
    updateAnnotation,
    addAnnotationReply,
    removeAnnotation,
    setFocusedAnnotation,
    addMediaAsset,
    removeMediaAsset,
    setMembers,
    setNekoStatus,
    setScreenShare,
    setViewProposals,
    updateRoomSummary,
    upsertRemoteLaser,
    removeRemoteLaser,
    addChatMessage,
    addReaction,
    pruneReactions,
    setCallParticipants,
  } = useRoomStore();

  const [socket] = useState(() => getFauveSocket());
  const [connected, setConnected] = useState(false);
  const [roomJoinSeq, setRoomJoinSeq] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [drawerTab, setDrawerTab] = useState<RoomTab>('annotations');
  const [panelHidden, setPanelHidden] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 64rem)');
    const closeMobilePanel = () => { if (wide.matches) setDrawerOpen(false); };
    wide.addEventListener('change', closeMobilePanel);
    return () => wide.removeEventListener('change', closeMobilePanel);
  }, []);
  const [copied, setCopied] = useState(false);
  const [driftMs, setDriftMs] = useState(0);
  const [nekoStats, setNekoStats] = useState<WebRtcStatsSnapshot | null>(null);
  const [offlineFallback, setOfflineFallback] = useState<CachedAnnotationRecord[] | null>(null);
  const [localInspectRequest, setLocalInspectRequest] = useState<{
    annotation: SavedAnnotation;
    seq: number;
  } | null>(null);
  const [proposalFeedback, setProposalFeedback] = useState<{
    accept: boolean;
    resolverName: string;
    seq: number;
  } | null>(null);

  const laserSamplesRef = useRef<number[]>([]);
  const [laserMetrics, setLaserMetrics] = useState<LaserLatencySummary>({
    count: 0,
    avgMs: 0,
    p95Ms: 0,
  });

  const { clockMetrics, resyncClock } = useClockSync(socket, connected);
  const clockOffsetRef = useRef(0);
  useEffect(() => {
    clockOffsetRef.current = clockMetrics.offsetMs;
  }, [clockMetrics.offsetMs]);

  // Periodically clear expired floating reactions
  useEffect(() => {
    const timer = setInterval(pruneReactions, 500);
    return () => clearInterval(timer);
  }, [pruneReactions]);

  // Assign this member's Fauve ink as their default drawing colour
  useEffect(() => {
    if (session?.memberKey) {
      setDrawColor(inkHexFor(session.memberKey));
    }
  }, [session?.memberKey, setDrawColor]);

  const refreshQuota = useCallback(async (roomId: string) => {
    try {
      const { quota: q } = await api.getQuota(roomId);
      setQuota(q);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let active = true;
    let joinedRoomId: string | null = null;
    const cleanupFns: Array<() => void> = [];

    const registerHandler = <K extends keyof Parameters<typeof socket.on>[0] extends never ? never : string>(
      event: K,
      handler: (...args: any[]) => void
    ) => {
      socket.on(event as any, handler as any);
      cleanupFns.push(() => socket.off(event as any, handler as any));
    };

    const init = async () => {
      setLoading(true);
      setError(null);
      setNekoStats(null);
      setRoomJoinSeq(0);
      try {
        let res = await api.getRoomByCode(roomCode);
        if (!active) return;
        if (res.requiresJoin || !res.snapshot) {
          if (session?.role === 'host') {
            await api.guestJoinRoom(roomCode, session.displayName);
            if (!active) return;
            res = await api.getRoomByCode(roomCode);
            if (!active) return;
          }
          if (res.requiresJoin || !res.snapshot) {
            onRequireGuestJoin(roomCode);
            return;
          }
        }

        const roomSnapshot = res.snapshot;
        setSnapshot(roomSnapshot);
        if (session?.memberKey) {
          void cacheRoomForOffline(session.memberKey, roomSnapshot.room);
          void cacheAnnotationsForOffline(
            session.memberKey,
            roomSnapshot.room.id,
            roomSnapshot.annotations
          );
        }
        void refreshQuota(roomSnapshot.room.id);
        setLoading(false);

        const syncAnnotationsCache = () => {
          const st = useRoomStore.getState().snapshot;
          if (st && session?.memberKey) {
            void cacheAnnotationsForOffline(session.memberKey, st.room.id, st.annotations);
          }
        };

        const joinRoom = () => {
          if (!active) return;
          setConnected(true);
          void resyncClock();
          joinedRoomId = roomSnapshot.room.id;
          socket.emit('room:join', { roomId: roomSnapshot.room.id }, (ack) => {
            if (!active) return;
            if (!ack?.ok || !ack.data) {
              setConnected(false);
              setError(ack?.error ?? t('roomLoadFailed'));
              return;
            }
            setSnapshot(ack.data);
            setRoomJoinSeq((n) => n + 1);
            if (session?.memberKey) {
              void cacheAnnotationsForOffline(
                session.memberKey,
                ack.data.room.id,
                ack.data.annotations
              );
            }
          });
        };

        const onDisconnect = () => setConnected(false);
        const onLaserMove = (payload: Parameters<typeof upsertRemoteLaser>[0]) => {
          upsertRemoteLaser(payload);
          if (payload.ts > 0) {
            const estimatedServerNow = Date.now() + clockOffsetRef.current;
            const e2eMs = Math.max(0, Math.round(estimatedServerNow - payload.ts));
            if (e2eMs <= 5000) {
              const list = laserSamplesRef.current;
              list.push(e2eMs);
              if (list.length > 60) list.shift();
              const sorted = [...list].sort((a, b) => a - b);
              const avgMs = Math.round(list.reduce((a, b) => a + b, 0) / list.length);
              const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
              setLaserMetrics({ count: list.length, avgMs, p95Ms });
            }
          }
        };
        const onLaserEnd = ({ memberKey }: { memberKey: string }) => removeRemoteLaser(memberKey);
        const onStrokeRemoved = ({ strokeId }: { strokeId: string }) => removeLiveStroke(strokeId);
        const onAnnCreated = (ann: SavedAnnotation) => {
          addAnnotation(ann);
          syncAnnotationsCache();
        };
        const onAnnUpdated = (ann: SavedAnnotation) => {
          updateAnnotation(ann);
          syncAnnotationsCache();
        };
        const onAnnReplied = ({ annotationId, reply }: { annotationId: string; reply: any }) => {
          addAnnotationReply(annotationId, reply);
          syncAnnotationsCache();
        };
        const onAnnDeleted = ({ annotationId }: { annotationId: string }) => {
          removeAnnotation(annotationId);
          syncAnnotationsCache();
        };
        const onAnnFocused = ({ annotation }: { annotation: SavedAnnotation }) =>
          setFocusedAnnotation(annotation);
        const onMediaAdded = (asset: any) => {
          addMediaAsset(asset);
          void refreshQuota(asset.roomId);
        };
        const onMediaDeleted = ({ mediaId }: { mediaId: string }) => removeMediaAsset(mediaId);
        const onRoomUpdated = ({ room }: { room: any }) => updateRoomSummary(room);
        const onRoomDeleted = ({ roomId: deletedId }: { roomId: string }) => {
          if (useRoomStore.getState().snapshot?.room.id === deletedId) {
            onBack();
          }
        };
        const onMemberKicked = ({ memberKey }: { memberKey: string }) => {
          if (memberKey === session?.memberKey) {
            onBack();
          }
        };
        const onProposalResolved = (payload: any) => {
          if (payload.requesterKey === session?.memberKey) {
            setProposalFeedback((prev) => ({
              accept: payload.accept,
              resolverName: payload.resolverName,
              seq: (prev?.seq ?? 0) + 1,
            }));
          }
        };

        registerHandler('connect', joinRoom);
        registerHandler('disconnect', onDisconnect);
        registerHandler('stage:updated', applyStageUpdate);
        registerHandler('playback:state', applyPlaybackState);
        registerHandler('laser:move', onLaserMove);
        registerHandler('laser:end', onLaserEnd);
        registerHandler('draw:live-stroke', addLiveStroke);
        registerHandler('draw:stroke-removed', onStrokeRemoved);
        registerHandler('draw:clear-live', clearLiveStrokes);
        registerHandler('annotation:created', onAnnCreated);
        registerHandler('annotation:updated', onAnnUpdated);
        registerHandler('annotation:replied', onAnnReplied);
        registerHandler('annotation:deleted', onAnnDeleted);
        registerHandler('annotation:focused', onAnnFocused);
        registerHandler('media:added', onMediaAdded);
        registerHandler('media:deleted', onMediaDeleted);
        registerHandler('members:updated', setMembers);
        registerHandler('neko:status', setNekoStatus);
        registerHandler('chat:message', addChatMessage);
        registerHandler('reaction:burst', addReaction);
        registerHandler('call:participants', setCallParticipants);
        registerHandler('room:updated', onRoomUpdated);
        registerHandler('room:deleted', onRoomDeleted);
        registerHandler('member:kicked', onMemberKicked);
        registerHandler('screenshare:status', setScreenShare);
        registerHandler('stage:proposals-updated', setViewProposals);
        registerHandler('stage:proposal-resolved', onProposalResolved);

        if (!socket.connected) {
          socket.connect();
        } else {
          joinRoom();
        }
      } catch (err: unknown) {
        if (!active) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : 'Không thể mở phòng.');
      }
    };

    void init();

    return () => {
      active = false;
      for (const off of cleanupFns) {
        off();
      }
      if (joinedRoomId && socket.connected) {
        socket.emit('room:leave', { roomId: joinedRoomId });
      }
      setSnapshot(null);
    };
  }, [roomCode]);

  const call = useRoomCall({
    socket,
    roomId: snapshot?.room.id ?? '',
    myMemberKey: session?.memberKey ?? '',
    participants: snapshot?.callParticipants ?? [],
    roomJoinSeq,
  });

  const screen = useScreenShare({
    socket,
    roomId: snapshot?.room.id ?? '',
    myMemberKey: session?.memberKey ?? '',
    screenShare: snapshot?.screenShare ?? {
      active: false,
      sharerKey: null,
      sharerName: null,
      hasAudio: false,
      preset: 'motion',
    },
    members: snapshot?.members ?? [],
    roomJoinSeq,
    onStatsUpdate: useCallback((st: WebRtcStatsSnapshot | null) => {
      if (st) setNekoStats(st);
    }, []),
  });

  if (loading) {
    return (
      <div
        role="status"
        className="flex h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg-grouped)] text-[15px] text-[var(--label-2)]"
      >
        <span className="apple-spinner" aria-hidden="true" />
        <span>{t('loadingRoom')}</span>
      </div>
    );
  }

  if (error || !snapshot || !session) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-[var(--bg-grouped)] px-4 text-center">
        <CircleAlert size={48} className="text-[var(--red-text)]" aria-hidden="true" />
        <p role="alert" className="max-w-sm text-[15px] font-medium text-[var(--red-text)]">
          {error ?? t('roomLoadFailed')}
        </p>
        <button
          type="button"
          onClick={onBack}
          className="apple-btn-tinted apple-hit-target px-4 text-[15px]"
        >
          {t('backToDashboard')}
        </button>
      </div>
    );
  }

  const roomId = snapshot.room.id;
  const selfMember = snapshot.members.find((m) => m.memberKey === session.memberKey);
  const isHost =
    session.role === 'host' && session.userId === snapshot.room.hostUserId;
  const canDraw = isHost || Boolean(selfMember?.canDraw);
  const canControl = isHost || Boolean(selfMember?.canControl);

  const currentMedia =
    snapshot.mediaAssets.find((m) => m.id === snapshot.currentMediaId) ?? null;

  const inviteUrl = `${window.location.origin}/?join=${snapshot.room.code}`;

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleShareInvite = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Fauve — ${snapshot.room.name}`,
          text: `Tham gia phòng xem chung Fauve (mã ${snapshot.room.code})`,
          url: inviteUrl,
        });
        return;
      } catch {
        // fallback to copy
      }
    }
    await handleCopyInvite();
  };

  const handleSelectSource = (
    sourceType: StageSourceType,
    mediaId?: string
  ) => {
    setDrawerOpen(false);
    setLocalHostPreviewAsset(null);
    socket.emit('stage:set-source', {
      roomId,
      sourceType,
      mediaId: mediaId ?? null,
    });
  };

  const handlePreviewLocalUpload = (item: UploadQueueItem) => {
    if (item.kind === 'document') return;
    setLocalHostPreviewAsset({
      id: item.id,
      url: item.localPreviewUrl,
      kind: item.kind,
      name: item.name,
    });
  };

  const handlePlaybackCommand = (
    command: 'play' | 'pause' | 'seek',
    positionSec: number
  ) => {
    socket.emit('playback:command', {
      roomId,
      stateVersion: snapshot.playback.stateVersion,
      command,
      positionSec,
    });
  };

  const handleLaserMove = (pt: NormalizedPoint) => {
    socket.emit('laser:move', {
      roomId,
      x: pt.x,
      y: pt.y,
      color: drawColor,
      ts: Math.round(Date.now() + clockOffsetRef.current),
    });
  };

  const handleLaserEnd = () => {
    socket.emit('laser:end', { roomId });
  };

  const handleCommitStroke = (stroke: Stroke) => {
    const withAuthor: Stroke = {
      ...stroke,
      authorKey: session.memberKey,
      authorName: session.displayName,
    };
    addLiveStroke(withAuthor);
    socket.emit('draw:live-stroke', { roomId, stroke: withAuthor });
  };

  const handleUndoStroke = () => {
    popLastOwnStroke(session.memberKey);
    socket.emit('draw:undo-live', { roomId });
  };

  const handleClearLive = () => {
    socket.emit('draw:clear-live', { roomId });
  };

  const handleSaveAnnotation = async (opts: {
    strokes: Stroke[];
    category: AnnotationCategory;
    message: string;
    timestampSec: number | null;
    previewDataUrl: string | null;
    isDetached: boolean;
  }): Promise<SavedAnnotation> => {
    const { annotation } = await api.createAnnotation(roomId, {
      mediaId: snapshot.currentMediaId,
      strokes: opts.strokes,
      category: opts.category,
      message: opts.message,
      timestampSec: opts.timestampSec,
      previewDataUrl: opts.previewDataUrl,
    });
    addAnnotation(annotation);
    if (!opts.isDetached) {
      socket.emit('draw:clear-live', { roomId });
    }
    const nextAnns = useRoomStore.getState().snapshot?.annotations ?? [];
    void cacheAnnotationsForOffline(session.memberKey, roomId, nextAnns);
    return annotation;
  };

  const handleUpdateAnnotation = async (
    annotationId: string,
    patch: { resolved?: boolean; category?: AnnotationCategory }
  ) => {
    const { annotation } = await api.updateAnnotation(roomId, annotationId, patch);
    updateAnnotation(annotation);
    const nextAnns = useRoomStore.getState().snapshot?.annotations ?? [];
    void cacheAnnotationsForOffline(session.memberKey, roomId, nextAnns);
  };

  const handleReplyAnnotation = async (annotationId: string, message: string) => {
    const { reply } = await api.replyAnnotation(roomId, annotationId, message);
    addAnnotationReply(annotationId, reply);
    const nextAnns = useRoomStore.getState().snapshot?.annotations ?? [];
    void cacheAnnotationsForOffline(session.memberKey, roomId, nextAnns);
  };

  const handleLocalInspectAnnotation = (annotation: SavedAnnotation) => {
    setLocalInspectRequest((prev) => ({ annotation, seq: (prev?.seq ?? 0) + 1 }));
    setDrawerOpen(false);
  };

  const handleProposeView = (opts: {
    sourceType: 'image' | 'mp4' | 'document';
    mediaId: string | null;
    positionSec: number | null;
    annotationId?: string | null;
    note?: string | null;
  }): Promise<void> => {
    return new Promise((resolve, reject) => {
      socket.emit('stage:propose-view', { roomId, ...opts }, (ack) => {
        if (ack?.ok) resolve();
        else reject(new Error(ack?.error ?? 'Không thể gửi lời mời xem.'));
      });
    });
  };

  const handleResolveProposal = (proposalId: string, accept: boolean): Promise<void> => {
    return new Promise((resolve, reject) => {
      socket.emit('stage:resolve-proposal', { roomId, proposalId, accept }, (ack) => {
        if (ack?.ok) resolve();
        else reject(new Error(ack?.error ?? 'Không thể xử lý lời mời xem.'));
      });
    });
  };

  const handleJumpAnnotation = (annotationId: string) => {
    setLocalHostPreviewAsset(null);
    setDrawerOpen(false);
    socket.emit('annotation:jump', { roomId, annotationId });
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    await api.deleteAnnotation(roomId, annotationId);
    removeAnnotation(annotationId);
    const nextAnns = useRoomStore.getState().snapshot?.annotations ?? [];
    void cacheAnnotationsForOffline(session.memberKey, roomId, nextAnns);
  };

  const handleDeleteMedia = async (mediaId: string) => {
    await api.deleteMedia(roomId, mediaId);
    removeMediaAsset(mediaId);
    void refreshQuota(roomId);
  };

  const handleTogglePermission = (
    memberKey: string,
    patch: { canDraw?: boolean; canControl?: boolean }
  ) => {
    socket.emit('member:permissions', { roomId, memberKey, ...patch });
  };

  const handleKickMember = async (memberKey: string) => {
    const ok = await confirmDialog({
      title: t('kickTitle'),
      message: t('kickConfirm'),
      confirmLabel: t('kickBtn'),
      destructive: true,
    });
    if (!ok) return;
    await api.kickMember(roomId, memberKey);
  };

  const handleNavigateNeko = (url: string): Promise<string> => {
    return new Promise((resolve, reject) => {
      socket.emit('neko:navigate', { roomId, url }, (ack) => {
        if (ack?.ok) resolve(ack.data?.url ?? url);
        else reject(new Error(ack?.error ?? 'Không thể điều hướng URL.'));
      });
    });
  };

  const handleStopNeko = async () => {
    const res = await api.stopNekoSession(roomId);
    setNekoStatus(res.status);
    setNekoStats(null);
  };

  const handleResetRoomBrowser = async () => {
    const ok = await confirmDialog({
      title: t('resetRoomBrowserTitle'),
      message: t('resetRoomBrowserMsg'),
      confirmLabel: t('resetProfileBtn'),
      destructive: true,
    });
    if (!ok) return;
    await api.resetRoomNekoProfile(roomId);
  };

  const handleSendChat = async (content: string) => {
    if (!socket.connected) throw new Error(t('chatSendError'));
    const ack = await socket.timeout(10000).emitWithAck('chat:send', { roomId, content }).catch(() => null);
    if (!ack?.ok) throw new Error(ack?.error ?? t('chatSendError'));
  };

  const handleSendReaction = (emoji: string) => {
    socket.emit('reaction:send', { roomId, emoji });
  };

  const handleOpenOfflineCached = async () => {
    const list = await getCachedAnnotations(session.memberKey, roomId);
    setOfflineFallback(list);
  };

  const onlineMembers = snapshot.members.filter((m) => m.online);

  return (
    <div data-collapsed={panelHidden} className="studio flex h-dvh flex-col bg-[var(--bg-grouped)]">
      {/* Layer 2: Functional Liquid Glass Top Bar (toolbars.md: uncluttered, overflow in More menu) */}
      <div
        inert={drawerOpen}
        className="studio-header"
        style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}
      >
        <header className="apple-glass flex items-center justify-between gap-2 rounded-[18px] px-2.5 py-2 sm:px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={onBack}
              aria-label={t('backToDashboard')}
              title={t('backToDashboard')}
              className="apple-icon-btn"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-[15px] font-semibold tracking-tight text-[var(--label)]">
                  {snapshot.room.name}
                </h1>
                <span className="hidden shrink-0 rounded-full bg-[var(--accent-tint)] px-2 py-0.5 font-mono text-[11px] font-bold tracking-wider text-[var(--accent-text)] sm:inline-block">
                  {snapshot.room.code}
                </span>
              </div>
              <p className="font-mono text-xs tracking-wider text-[var(--accent-text)] sm:hidden">{snapshot.room.code}</p>
              <p className="hidden truncate text-[12px] text-[var(--label-2)] sm:block">
                <span className={`status-dot mr-1.5 ${connected && isOnline ? 'bg-[var(--green)]' : 'bg-[var(--amber)]'}`} />
                {!isOnline ? t('offlineBadge') : connected ? t('connectedStatus') : t('reconnectingStatus')} · {session.displayName}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <ThemeToggle />
            {/* Fauve Ink Presence Stack */}
            {onlineMembers.length > 0 && (
              <div className="hidden md:flex">
                <PresenceStack members={onlineMembers} label={t('membersInRoom')} />
              </div>
            )}

            <CallDock
              joined={call.joined}
              audioEnabled={call.audioEnabled}
              videoEnabled={call.videoEnabled}
              callError={call.callError}
              localStream={call.localStream}
              participants={snapshot.callParticipants}
              remotePeers={call.remotePeers}
              onJoin={call.joinCall}
              onLeave={call.leaveCall}
              onToggleMic={call.toggleMic}
              onToggleCamera={call.toggleCamera}
              onSetPeerVolume={call.setPeerVolume}
              onTogglePeerMute={call.togglePeerMute}
            />

            <button
              type="button"
              onClick={() => void handleCopyInvite()}
              aria-label={t('inviteLink')}
              className="invite-button apple-btn-prominent apple-hit-target hidden px-4 text-sm sm:inline-flex"
            >
              {copied ? (
                <Check className="h-4 w-4 text-[var(--green-text)]" aria-hidden="true" />
              ) : (
                <UserPlus className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{copied ? t('copiedLink') : t('inviteLink')}</span>
            </button>

            <PullDownMenu
              label={t('moreActions')}
              icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
              header={
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--label)]">
                      <span
                        className={`status-dot ${
                          !isOnline
                            ? 'bg-[var(--amber)]'
                            : connected
                              ? 'bg-[var(--green)]'
                              : 'bg-[var(--amber)]'
                        }`}
                        aria-hidden="true"
                      />
                      {!isOnline
                        ? t('offlineBadge')
                        : connected
                          ? t('connectedStatus')
                          : t('reconnectingStatus')}
                    </span>
                    {isOnline && connected && (
                      <span className="font-mono text-[11px] text-[var(--label-2)]">
                        {clockMetrics.bestRttMs.toFixed(0)} ms
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-[12px] font-semibold tracking-wider text-[var(--accent-text)]">
                    {snapshot.room.code}
                  </p>
                </div>
              }
              items={[
                {
                  key: 'copy',
                  label: copied ? t('copiedLink') : t('inviteLink'),
                  icon: copied ? (
                    <Check className="h-4 w-4 text-[var(--green-text)]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  ),
                  onSelect: () => void handleCopyInvite(),
                },
                {
                  key: 'share',
                  label: t('shareInvite'),
                  icon: <Share2 className="h-4 w-4" aria-hidden="true" />,
                  onSelect: () => void handleShareInvite(),
                },
                {
                  key: 'offline',
                  label: t('offlineCacheBtn'),
                  icon: <WifiOff className="h-4 w-4 text-[var(--amber-text)]" aria-hidden="true" />,
                  onSelect: () => void handleOpenOfflineCached(),
                  hidden: isOnline,
                  separatorBefore: true,
                },
                {
                  key: 'lang',
                  label: t('languageMenu'),
                  icon: <Languages className="h-4 w-4" aria-hidden="true" />,
                  onSelect: toggleLang,
                  separatorBefore: isOnline,
                },
              ]}
            />

            <button type="button" className="apple-icon-btn hidden lg:inline-flex"
              onClick={() => setPanelHidden(!panelHidden)} title={t('drawerBtn')}
              aria-label={t('drawerBtn')} aria-expanded={!panelHidden}>
              {panelHidden ? <PanelRightOpen size={19} /> : <PanelRightClose size={19} />}
            </button>
            <button
              type="button"
              onClick={() => setDrawerOpen((o) => !o)}
              aria-label={t('drawerBtn')}
              aria-expanded={drawerOpen}
              className="mobile-panel-toggle apple-btn-tinted apple-hit-target bg-[var(--accent-tint)] px-2.5 text-[13px] font-semibold text-[var(--accent-text)] sm:px-3 lg:hidden"
            >
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{t('drawerBtn')}</span>
            </button>
          </div>
        </header>
      </div>

      {/* Main Stage-First Body */}
      <main className="flex min-h-0 flex-1 gap-3 p-2.5 sm:p-3">
        <div inert={drawerOpen} className="min-w-0 flex-1">
          <StageView
            roomId={roomId}
            currentMemberKey={session.memberKey}
            isHost={isHost}
            canDraw={canDraw}
            canControl={canControl}
            sourceType={snapshot.currentSourceType}
            currentMedia={currentMedia}
            localPreview={localHostPreviewAsset}
            playback={snapshot.playback}
            clockOffsetMs={clockMetrics.offsetMs}
            lastBroadcastImmediateSeq={lastBroadcastImmediateSeq}
            stageMode={stageMode}
            drawTool={drawTool}
            drawColor={drawColor}
            drawWidth={drawWidth}
            liveStrokes={snapshot.liveStrokes}
            annotations={snapshot.annotations}
            remoteLasers={remoteLasers}
            reactions={reactions}
            showReactions={showReactions}
            nekoStatus={snapshot.nekoStatus}
            screenShare={snapshot.screenShare}
            screenStream={screen.activeStream}
            isScreenSharer={screen.isSharer}
            onStartScreenShare={screen.startScreenShare}
            onStopScreenShare={screen.stopScreenShare}
            onSetStageMode={setStageMode}
            onSetDrawTool={setDrawTool}
            onSetDrawColor={setDrawColor}
            onSetDrawWidth={setDrawWidth}
            onPlaybackCommand={handlePlaybackCommand}
            onLaserMove={handleLaserMove}
            onLaserEnd={handleLaserEnd}
            onCommitStroke={handleCommitStroke}
            onUndoStroke={handleUndoStroke}
            onClearLive={handleClearLive}
            focusedAnnotation={focusedAnnotation}
            localInspectRequest={localInspectRequest}
            onClearLocalInspectRequest={() => setLocalInspectRequest(null)}
            onCloseLocalPreview={() => setLocalHostPreviewAsset(null)}
            viewProposals={snapshot.viewProposals ?? []}
            proposalFeedback={proposalFeedback}
            onClearFocusedAnnotation={() => setFocusedAnnotation(null)}
            onProposeView={handleProposeView}
            onResolveProposal={handleResolveProposal}
            onSaveAnnotation={handleSaveAnnotation}
            onUpdateAnnotation={handleUpdateAnnotation}
            onReplyAnnotation={handleReplyAnnotation}
            onJumpAnnotation={handleJumpAnnotation}
            onNavigateNeko={handleNavigateNeko}
            onStopNeko={handleStopNeko}
            onSyncNekoStatus={setNekoStatus}
            onOpenFiles={() => {
              setPanelHidden(false);
              setDrawerTab('media');
              setDrawerOpen(!window.matchMedia('(min-width: 64rem)').matches);
            }}
            onSwitchSourceBrowser={() => handleSelectSource('browser')}
            onDriftUpdate={setDriftMs}
            onNekoStatsUpdate={setNekoStats}
          />
        </div>

        <RoomDrawer
          tab={drawerTab}
          setTab={setDrawerTab}
          onOpenTab={(tab) => { setDrawerTab(tab); setDrawerOpen(true); }}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          roomId={roomId}
          isHost={isHost}
          canControl={canControl}
          canDraw={canDraw}
          currentMemberKey={session.memberKey}
          currentMediaId={snapshot.currentMediaId}
          currentSourceType={snapshot.currentSourceType}
          mediaAssets={snapshot.mediaAssets}
          annotations={snapshot.annotations}
          messages={snapshot.messages}
          members={snapshot.members}
          quota={quota}
          clockMetrics={clockMetrics}
          driftMs={driftMs}
          nekoActive={snapshot.nekoStatus.active}
          nekoStats={nekoStats}
          laserMetrics={laserMetrics}
          showReactions={showReactions}
          screenShare={snapshot.screenShare}
          screenShareError={screen.shareError}
          onStartScreenShare={screen.startScreenShare}
          onStopScreenShare={screen.stopScreenShare}
          callJoined={call.joined}
          callAudioEnabled={call.audioEnabled}
          callVideoEnabled={call.videoEnabled}
          callParticipants={snapshot.callParticipants}
          onJoinCall={call.joinCall}
          onLeaveCall={call.leaveCall}
          onToggleMic={call.toggleMic}
          onToggleCamera={call.toggleCamera}
          onResetRoomBrowser={handleResetRoomBrowser}
          onToggleShowReactions={() => setShowReactions(!showReactions)}
          onSelectSource={handleSelectSource}
          onPreviewLocalUpload={handlePreviewLocalUpload}
          onJumpAnnotation={handleJumpAnnotation}
          onLocalInspectAnnotation={handleLocalInspectAnnotation}
          onProposeView={handleProposeView}
          onUpdateAnnotation={handleUpdateAnnotation}
          onReplyAnnotation={handleReplyAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onDeleteMedia={handleDeleteMedia}
          onTogglePermission={handleTogglePermission}
          onKickMember={handleKickMember}
          onSendChat={handleSendChat}
          onSendReaction={handleSendReaction}
        />
      </main>

      {offlineFallback && (
        <OfflineReviewModal
          roomName={snapshot.room.name}
          annotations={offlineFallback}
          onClose={() => setOfflineFallback(null)}
        />
      )}
    </div>
  );
}
