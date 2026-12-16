import type { Quality } from '../lib/streamQuality.js';
import { RoomFileInput } from './RoomFileInput.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Globe,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  MonitorUp,
  MousePointer2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Send,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  AnnotationCategory,
  LaserPayload,
  MediaAsset,
  NekoStatus,
  NormalizedPoint,
  PlaybackState,
  ReactionPayload,
  SavedAnnotation,
  ScreenShareState,
  StageSourceType,
  Stroke,
  ViewProposal,
  WebRtcStatsSnapshot,
} from '@fauve/shared';
import { AnnotationCanvas } from './AnnotationCanvas.js';
import { NekoViewport, type NekoViewportHandle } from './NekoViewport.js';
import { useMp4Sync } from '../hooks/useMp4Sync.js';
import { useT } from '../i18n/translations.js';
import { DrawingTools } from './DrawingTools.js';
import { Sheet } from './Sheet.js';
import type { DrawTool, StageMode } from '../stores/roomStore.js';

interface Props {
  roomId: string;
  currentMemberKey: string;
  isHost: boolean;
  canDraw: boolean;
  canControl: boolean;
  sourceType: StageSourceType;
  currentMedia: MediaAsset | null;
  localPreview: { id: string; url: string; kind: 'image' | 'mp4'; name: string } | null;
  playback: PlaybackState;
  clockOffsetMs: number;
  lastBroadcastImmediateSeq: number;
  stageMode: StageMode;
  drawTool: DrawTool;
  drawColor: string;
  drawWidth: number;
  liveStrokes: Stroke[];
  annotations: SavedAnnotation[];
  remoteLasers: Record<string, LaserPayload>;
  reactions: ReactionPayload[];
  showReactions: boolean;
  nekoStatus: NekoStatus;
  screenShare: ScreenShareState;
  screenStream: MediaStream | null;
  isScreenSharer: boolean;
  onStartScreenShare: (preset: 'motion' | 'detail') => Promise<void>;
  onStopScreenShare: () => void;
  onSetStageMode: (mode: StageMode) => void;
  onSetDrawTool: (tool: DrawTool) => void;
  onSetDrawColor: (color: string) => void;
  onSetDrawWidth: (w: number) => void;
  onPlaybackCommand: (cmd: 'play' | 'pause' | 'seek', posSec: number) => void;
  onLaserMove: (pt: NormalizedPoint) => void;
  onLaserEnd: () => void;
  onCommitStroke: (stroke: Stroke) => void;
  onUndoStroke: () => void;
  onClearLive: () => void;
  focusedAnnotation: SavedAnnotation | null;
  localInspectRequest: { annotation: SavedAnnotation; seq: number } | null;
  onClearLocalInspectRequest?: () => void;
  onCloseLocalPreview?: () => void;
  viewProposals: ViewProposal[];
  proposalFeedback: { accept: boolean; resolverName: string; seq: number } | null;
  onClearFocusedAnnotation: () => void;
  onProposeView: (opts: {
    sourceType: 'image' | 'mp4' | 'document';
    mediaId: string | null;
    positionSec: number | null;
    annotationId?: string | null;
    note?: string | null;
  }) => Promise<void>;
  onResolveProposal: (proposalId: string, accept: boolean) => Promise<void>;
  onSaveAnnotation: (opts: {
    strokes: Stroke[];
    category: AnnotationCategory;
    message: string;
    timestampSec: number | null;
    previewDataUrl: string | null;
    isDetached: boolean;
  }) => Promise<SavedAnnotation>;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { resolved?: boolean; category?: AnnotationCategory }
  ) => Promise<void>;
  onReplyAnnotation: (annotationId: string, message: string) => Promise<void>;
  onJumpAnnotation: (annotationId: string) => void;
  onNavigateNeko: (url: string) => Promise<string>;
  onStopNeko: () => Promise<void>;
  onOpenFiles: () => void;
  onSwitchSourceBrowser: () => void;
  onDriftUpdate?: (driftMs: number) => void;
  onNekoStatsUpdate?: (stats: WebRtcStatsSnapshot | null) => void;
  onSyncNekoStatus?: (status: NekoStatus) => void;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function detectIosNonStandalone(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true;
  return isIos && !isStandalone;
}

export function StageView({
  roomId,
  currentMemberKey,
  isHost,
  canDraw,
  canControl,
  sourceType,
  currentMedia,
  localPreview,
  playback,
  clockOffsetMs,
  lastBroadcastImmediateSeq,
  stageMode,
  drawTool,
  drawColor,
  drawWidth,
  liveStrokes,
  annotations,
  remoteLasers,
  reactions,
  showReactions,
  nekoStatus,
  screenShare,
  screenStream,
  isScreenSharer,
  onStartScreenShare,
  onStopScreenShare,
  onSetStageMode,
  onSetDrawTool,
  onSetDrawColor,
  onSetDrawWidth,
  onPlaybackCommand,
  onLaserMove,
  onLaserEnd,
  onCommitStroke,
  onUndoStroke,
  onClearLive,
  focusedAnnotation,
  localInspectRequest,
  onClearLocalInspectRequest,
  onCloseLocalPreview,
  viewProposals,
  proposalFeedback,
  onClearFocusedAnnotation,
  onProposeView,
  onResolveProposal,
  onSaveAnnotation,
  onUpdateAnnotation,
  onReplyAnnotation,
  onJumpAnnotation,
  onNavigateNeko,
  onStopNeko,
  onOpenFiles,
  onSwitchSourceBrowser,
  onDriftUpdate,
  onNekoStatsUpdate,
  onSyncNekoStatus,
}: Props) {
  const { t, lang } = useT();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const nekoRef = useRef<NekoViewportHandle | null>(null);

  const [mediaDim, setMediaDim] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [quality, setQuality] = useState<Quality>('auto');
  const [lightStream, setLightStream] = useState<boolean | null>(null);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [screenAutoplayMuted, setScreenAutoplayMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [iosCinemaMode, setIosCinemaMode] = useState(false);
  const [hudCollapsed, setHudCollapsed] = useState(false);
  const [floatingUrlOpen, setFloatingUrlOpen] = useState(false);
  const [mobileKbOpen, setMobileKbOpen] = useState(false);
  const [inlineUrl, setInlineUrl] = useState(nekoStatus.currentUrl || 'https://www.youtube.com');
  const [inlineUrlError, setInlineUrlError] = useState<string | null>(null);
  const [iosTipDismissed, setIosTipDismissed] = useState(false);
  const [mp4Error, setMp4Error] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 4500);
    return () => clearTimeout(timer);
  }, [actionError]);

  // Save annotation modal state
  const [saveOpen, setSaveOpen] = useState(false);
  const [noteCategory, setNoteCategory] = useState<AnnotationCategory>('feedback');
  const [noteMessage, setNoteMessage] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [autoCatchUpAfterSave, setAutoCatchUpAfterSave] = useState(false);

  // Smart collaborative annotation & local-detach state
  const [localDetached, setLocalDetached] = useState(false);
  const [localDocPage, setLocalDocPage] = useState(1);
  const [localDraftStrokes, setLocalDraftStrokes] = useState<Stroke[]>([]);
  const [localVideoPaused, setLocalVideoPaused] = useState(true);
  const [catchUpSeq, setCatchUpSeq] = useState(0);
  const [showSavedPins, setShowSavedPins] = useState(true);
  const [selectedStageAnnId, setSelectedStageAnnId] = useState<string | null>(null);
  const [stageReplyDraft, setStageReplyDraft] = useState('');
  const [sendingStageReply, setSendingStageReply] = useState(false);
  const [sendingProposal, setSendingProposal] = useState(false);
  const [proposalToast, setProposalToast] = useState<{ accept: boolean; text: string } | null>(
    null
  );

  const isIosNonStandalone = detectIosNonStandalone();

  const activeKind: StageSourceType = localPreview ? localPreview.kind : sourceType;

  const mediaUrl = localPreview
    ? localPreview.url
    : currentMedia
      ? `/api/media/${currentMedia.id}/file`
      : null;

  const totalDocPages = Math.max(1, currentMedia?.pageCount ?? 1);
  const presenterDocPage =
    activeKind === 'document'
      ? Math.max(1, Math.min(totalDocPages, Math.round(playback.refPositionSec || 1)))
      : 1;
  const effectiveDocPage =
    activeKind === 'document' && localDetached ? localDocPage : presenterDocPage;
  const docPageUrl =
    activeKind === 'document' && currentMedia
      ? `/api/media/${currentMedia.id}/pages/${effectiveDocPage}`
      : null;

  const {
    autoplayBlocked,
    driftMs,
    liveTargetSec,
    handleJoinPlayback,
    handleRecoveredFromWaiting,
  } = useMp4Sync({
    videoRef,
    active: activeKind === 'mp4' && !localPreview && Boolean(mediaUrl),
    playback,
    clockOffsetMs,
    lastBroadcastImmediate: lastBroadcastImmediateSeq,
    detached: localDetached,
    catchUpSeq,
  });

  // Reset local detach & MP4 time state when room switches media/source
  useEffect(() => {
    setLocalDetached(false);
    setLocalDraftStrokes([]);
    setSelectedStageAnnId(null);
    setCurrentTime(0);
    setDuration(0);
  }, [currentMedia?.id, activeKind]);

  // Sync highlighted pin when presenter jumps room to an annotation
  useEffect(() => {
    if (focusedAnnotation) {
      setSelectedStageAnnId(focusedAnnotation.id);
      setShowSavedPins(true);
    }
  }, [focusedAnnotation]);

  // Show requester feedback toast and snap back to live if accepted
  useEffect(() => {
    if (!proposalFeedback) return;
    setProposalToast({
      accept: proposalFeedback.accept,
      text: proposalFeedback.accept ? t('proposalAcceptedToast') : t('proposalDeclinedToast'),
    });
    if (proposalFeedback.accept) {
      setLocalDraftStrokes([]);
      setLocalDetached(false);
      setCatchUpSeq((c) => c + 1);
    }
    const timer = setTimeout(() => setProposalToast(null), 4200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposalFeedback]);

  // Handle local inspect request from RoomDrawer (especially for viewers without canControl)
  useEffect(() => {
    if (!localInspectRequest) return;
    const ann = localInspectRequest.annotation;
    if (activeKind !== 'mp4' && activeKind !== 'document' && activeKind !== 'image') {
      onClearLocalInspectRequest?.();
      return;
    }
    if (ann.mediaId && currentMedia && ann.mediaId !== currentMedia.id) {
      onClearLocalInspectRequest?.();
      return;
    }

    if (activeKind === 'mp4' && ann.timestampSec !== null) {
      setLocalDetached(true);
      const v = videoRef.current;
      if (v) {
        v.pause();
        v.currentTime = ann.timestampSec;
      }
      setCurrentTime(ann.timestampSec);
      setLocalVideoPaused(true);
    } else if (activeKind === 'document' && ann.timestampSec !== null) {
      setLocalDetached(true);
      setLocalDocPage(Math.max(1, Math.min(totalDocPages, Math.round(ann.timestampSec))));
    }
    setShowSavedPins(true);
    setSelectedStageAnnId(ann.id);
    onClearLocalInspectRequest?.();
  }, [localInspectRequest, activeKind, currentMedia, totalDocPages, onClearLocalInspectRequest]);

  useEffect(() => {
    setInlineUrl(nekoStatus.currentUrl);
  }, [nekoStatus.currentUrl]);

  useEffect(() => {
    onDriftUpdate?.(driftMs);
  }, [driftMs, onDriftUpdate]);

  useEffect(() => {
    setMp4Error(null);
  }, [mediaUrl, activeKind]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = muted ? 0 : volume;
    v.muted = muted;
  }, [volume, muted, mediaUrl, activeKind]);

  // Attach WebRTC Screen Share stream & manage low-latency playback + audio
  useEffect(() => {
    const sv = screenVideoRef.current;
    if (!sv || activeKind !== 'screenshare') return;
    sv.srcObject = screenStream;
    setScreenAutoplayMuted(false);
    if (!screenStream) return;
    const effectiveMuted = isScreenSharer || muted;
    sv.muted = effectiveMuted;
    sv.volume = effectiveMuted ? 0 : volume;
    void sv.play().catch(async (err: unknown) => {
      if (err instanceof Error && err.name === 'NotAllowedError') {
        sv.muted = true;
        setScreenAutoplayMuted(true);
        await sv.play().catch(() => {});
      }
    });
  }, [screenStream, activeKind, isScreenSharer]);

  useEffect(() => {
    const sv = screenVideoRef.current;
    if (!sv || activeKind !== 'screenshare') return;
    const effectiveMuted = isScreenSharer || muted || screenAutoplayMuted;
    sv.muted = effectiveMuted;
    sv.volume = effectiveMuted ? 0 : volume;
  }, [volume, muted, screenAutoplayMuted, isScreenSharer, activeKind]);

  // Preload adjacent document pages for instant slide flipping
  useEffect(() => {
    if (activeKind !== 'document' || !currentMedia) return;
    for (const offset of [1, -1]) {
      const target = effectiveDocPage + offset;
      if (target >= 1 && target <= totalDocPages) {
        const pre = new Image();
        pre.src = `/api/media/${currentMedia.id}/pages/${target}`;
      }
    }
  }, [activeKind, currentMedia, effectiveDocPage, totalDocPages]);

  const enterLocalDetach = useCallback(
    (opts?: { targetPos?: number; switchToAnnotate?: boolean }) => {
      if (localPreview || (activeKind !== 'mp4' && activeKind !== 'document')) return;
      setLocalDetached(true);
      if (activeKind === 'mp4') {
        const v = videoRef.current;
        if (v) {
          v.pause();
          if (typeof opts?.targetPos === 'number' && Number.isFinite(opts.targetPos)) {
            v.currentTime = opts.targetPos;
            setCurrentTime(opts.targetPos);
          }
        }
        setLocalVideoPaused(true);
      } else if (activeKind === 'document') {
        const nextPage =
          typeof opts?.targetPos === 'number'
            ? Math.max(1, Math.min(totalDocPages, Math.round(opts.targetPos)))
            : presenterDocPage;
        setLocalDocPage(nextPage);
      }
      if (opts?.switchToAnnotate && canDraw) {
        onSetStageMode('annotate');
      }
    },
    [localPreview, activeKind, totalDocPages, presenterDocPage, canDraw, onSetStageMode]
  );

  const handleCatchUpLive = useCallback(() => {
    setLocalDraftStrokes([]);
    setLocalDetached(false);
    setSelectedStageAnnId(null);
    onClearFocusedAnnotation();
    setCatchUpSeq((c) => c + 1);
  }, [onClearFocusedAnnotation]);

  const atMediaEnd =
    activeKind === 'mp4' &&
    !localDetached &&
    duration > 0 &&
    currentTime >= duration - 0.15 &&
    (Boolean(videoRef.current?.ended) || liveTargetSec >= duration - 0.05);

  const handleToggleMp4PlayPause = useCallback(() => {
    const v = videoRef.current;
    if (localDetached || !canControl) {
      if (!localDetached) {
        setLocalDetached(true);
      }
      if (!v) return;
      if (v.paused) {
        void v.play().catch(() => {});
        setLocalVideoPaused(false);
      } else {
        v.pause();
        setLocalVideoPaused(true);
      }
      return;
    }
    if (atMediaEnd) {
      onPlaybackCommand('play', 0);
      return;
    }
    const restartFromZero = playback.paused && duration > 0 && currentTime >= duration - 0.15;
    onPlaybackCommand(playback.paused ? 'play' : 'pause', restartFromZero ? 0 : currentTime);
  }, [localDetached, canControl, atMediaEnd, onPlaybackCommand, playback.paused, currentTime, duration]);

  const handleMp4Scrub = useCallback(
    (nextPos: number) => {
      setCurrentTime(nextPos);
      if (localDetached || !canControl) {
        if (!localDetached) setLocalDetached(true);
        if (videoRef.current) {
          videoRef.current.currentTime = nextPos;
        }
        return;
      }
      onPlaybackCommand('seek', nextPos);
    },
    [localDetached, canControl, onPlaybackCommand]
  );

  const handleDocStep = useCallback(
    (delta: number) => {
      const nextPage = Math.max(1, Math.min(totalDocPages, effectiveDocPage + delta));
      if (nextPage === effectiveDocPage) return;
      if (localDetached || !canControl) {
        setLocalDetached(true);
        setLocalDocPage(nextPage);
        return;
      }
      onPlaybackCommand('seek', nextPage);
    },
    [totalDocPages, effectiveDocPage, localDetached, canControl, onPlaybackCommand]
  );

  // Keyboard arrow navigation for documents (presenter live OR viewer in local detach)
  useEffect(() => {
    if (activeKind !== 'document' || stageMode !== 'control') return;
    if (!canControl && !localDetached) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (effectiveDocPage < totalDocPages) {
          e.preventDefault();
          handleDocStep(1);
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (effectiveDocPage > 1) {
          e.preventDefault();
          handleDocStep(-1);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeKind, canControl, localDetached, stageMode, effectiveDocPage, totalDocPages, handleDocStep]);

  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element };
      const fs = Boolean(document.fullscreenElement || doc.webkitFullscreenElement);
      setIsFullscreen(fs);
      if (!fs) {
        setFloatingUrlOpen(false);
        setMobileKbOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  // Lock body scroll during iOS Cinema Mode
  useEffect(() => {
    if (!iosCinemaMode) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.scrollTo(0, 1);
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [iosCinemaMode]);

  const toggleFullscreen = async () => {
    const el = wrapperRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    if (!el) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    if (document.fullscreenElement || doc.webkitFullscreenElement) {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
      setIosCinemaMode(false);
      setHudCollapsed(false);
      setFloatingUrlOpen(false);
      setMobileKbOpen(false);
      return;
    }

    if (iosCinemaMode) {
      setIosCinemaMode(false);
      setHudCollapsed(false);
      setFloatingUrlOpen(false);
      setMobileKbOpen(false);
      return;
    }

    setHudCollapsed(false);
    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fallback below
      }
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      try {
        await el.webkitRequestFullscreen();
        return;
      } catch {
        // Fallback below
      }
    }
    setIosCinemaMode(true);
  };

  const handleMediaDimensions = useCallback((w: number, h: number) => {
    setMediaDim((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  const captureThumbnailDataUrl = (): string | null => {
    try {
      const targetW = 480;
      const aspect = mediaDim.w > 0 && mediaDim.h > 0 ? mediaDim.h / mediaDim.w : 9 / 16;
      const targetH = Math.max(120, Math.round(targetW * aspect));
      const off = document.createElement('canvas');
      off.width = targetW;
      off.height = targetH;
      const ctx = off.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, targetW, targetH);

      if (activeKind === 'mp4' && videoRef.current && videoRef.current.readyState >= 2) {
        ctx.drawImage(videoRef.current, 0, 0, targetW, targetH);
      } else if (
        activeKind === 'screenshare' &&
        screenVideoRef.current &&
        screenVideoRef.current.readyState >= 2
      ) {
        ctx.drawImage(screenVideoRef.current, 0, 0, targetW, targetH);
      } else if (
        (activeKind === 'image' || activeKind === 'document') &&
        imgRef.current &&
        imgRef.current.complete
      ) {
        ctx.drawImage(imgRef.current, 0, 0, targetW, targetH);
      } else {
        ctx.fillStyle = '#94A3B8';
        ctx.font = '600 14px sans-serif';
        ctx.fillText('Fauve Browser / Stage Snapshot', 24, targetH / 2);
      }

      return off.toDataURL('image/jpeg', 0.72);
    } catch {
      return null;
    }
  };

  const handleConfirmSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteMessage.trim()) {
      setNoteError(t('noteRequiredMsg'));
      return;
    }
    const strokesToSave = localDetached ? localDraftStrokes : liveStrokes;
    if (strokesToSave.length === 0) {
      setNoteError(t('noteNeedStrokeMsg'));
      return;
    }
    setSavingNote(true);
    setNoteError(null);
    try {
      const previewDataUrl = captureThumbnailDataUrl();
      const ts =
        activeKind === 'mp4'
          ? Number(currentTime.toFixed(2))
          : activeKind === 'document'
            ? effectiveDocPage
            : null;
      const saved = await onSaveAnnotation({
        strokes: strokesToSave,
        category: noteCategory,
        message: noteMessage.trim(),
        timestampSec: ts,
        previewDataUrl,
        isDetached: localDetached,
      });
      if (localDetached) {
        setLocalDraftStrokes([]);
      }
      setShowSavedPins(true);
      setSelectedStageAnnId(saved.id);
      setNoteMessage('');
      setSaveOpen(false);
      if (autoCatchUpAfterSave && localDetached) {
        handleCatchUpLive();
      }
    } catch (err: unknown) {
      setNoteError(err instanceof Error ? err.message : 'Không thể lưu góp ý.');
    } finally {
      setSavingNote(false);
    }
  };

  const handleSubmitStageReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStageAnn || !stageReplyDraft.trim() || sendingStageReply) return;
    setSendingStageReply(true);
    try {
      await onReplyAnnotation(selectedStageAnn.id, stageReplyDraft.trim());
      setStageReplyDraft('');
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Không thể gửi phản hồi.');
    } finally {
      setSendingStageReply(false);
    }
  };

  const handleStageCommitStroke = (stroke: Stroke) => {
    if (localDetached) {
      setLocalDraftStrokes((prev) => [...prev, stroke]);
    } else {
      onCommitStroke(stroke);
    }
  };

  const handleStageUndoStroke = () => {
    if (localDetached) {
      setLocalDraftStrokes((prev) => prev.slice(0, -1));
    } else {
      onUndoStroke();
    }
  };

  const handleStageClearLive = () => {
    if (localDetached) {
      setLocalDraftStrokes([]);
    } else {
      onClearLive();
    }
  };

  const handleSubmitInlineUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canControl) return;
    setInlineUrlError(null);
    try {
      await nekoRef.current?.navigateToUrl(inlineUrl);
      (document.activeElement as HTMLElement | null)?.blur?.();
    } catch (err: unknown) {
      setInlineUrlError(err instanceof Error ? err.message : 'URL không hợp lệ.');
    }
  };

  const mp4Annotations =
    activeKind === 'mp4' && currentMedia
      ? annotations.filter((a) => a.mediaId === currentMedia.id && a.timestampSec !== null)
      : [];

  const activeHighlightId = selectedStageAnnId ?? focusedAnnotation?.id ?? null;

  const visibleSavedAnnotations =
    !localPreview &&
    currentMedia &&
    (activeKind === 'image' || activeKind === 'mp4' || activeKind === 'document')
      ? annotations.filter((a) => {
          if (a.mediaId !== currentMedia.id) return false;
          if (a.resolved && a.id !== activeHighlightId) return false;
          if (activeKind === 'image') return true;
          if (activeKind === 'document') {
            return Math.max(1, Math.round(a.timestampSec ?? 1)) === effectiveDocPage;
          }
          if (activeKind === 'mp4') {
            if (a.id === activeHighlightId) return true;
            if (a.timestampSec === null) return false;
            return currentTime >= a.timestampSec - 2.0 && currentTime <= a.timestampSec + 2.5;
          }
          return false;
        })
      : [];

  const selectedStageAnn = activeHighlightId
    ? annotations.find((a) => a.id === activeHighlightId) ?? null
    : null;

  const effectiveStrokes = localDetached ? localDraftStrokes : liveStrokes;
  const effectiveMp4Paused = localDetached ? localVideoPaused : playback.paused || atMediaEnd;

  const handleTimelineAnnotationClick = (ann: SavedAnnotation) => {
    if (canControl && !localDetached) {
      onJumpAnnotation(ann.id);
      setSelectedStageAnnId(ann.id);
      setShowSavedPins(true);
    } else {
      enterLocalDetach({ targetPos: ann.timestampSec ?? undefined, switchToAnnotate: false });
      setSelectedStageAnnId(ann.id);
      setShowSavedPins(true);
    }
  };

  const myPendingProposal = viewProposals.find((p) => p.requesterKey === currentMemberKey) ?? null;

  const handleSendDetachedProposal = async () => {
    if (sendingProposal || !currentMedia) return;
    if (activeKind !== 'document' && activeKind !== 'mp4' && activeKind !== 'image') return;
    setSendingProposal(true);
    try {
      await onProposeView({
        sourceType: activeKind,
        mediaId: currentMedia.id,
        positionSec:
          activeKind === 'document'
            ? effectiveDocPage
            : activeKind === 'mp4'
              ? Number(currentTime.toFixed(2))
              : null,
        annotationId: selectedStageAnn?.id ?? null,
        note: selectedStageAnn?.message ?? null,
      });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Không thể gửi lời mời xem.');
    } finally {
      setSendingProposal(false);
    }
  };

  const inAnyFullscreen = isFullscreen || iosCinemaMode;

  const renderDrawingTools = (compact: boolean) =>
    canDraw ? (
      <DrawingTools
        compact={compact}
        tool={drawTool}
        color={drawColor}
        width={drawWidth}
        onTool={onSetDrawTool}
        onColor={onSetDrawColor}
        onWidth={onSetDrawWidth}
        hasStrokes={effectiveStrokes.length > 0}
        onUndo={handleStageUndoStroke}
        onClear={handleStageClearLive}
        onSave={!localPreview && ['image', 'mp4', 'document'].includes(activeKind)
          ? () => { setNoteError(null); setSaveOpen(true); } : undefined}
      />
    ) : (
      <span
        className={`text-xs font-medium ${
          compact ? 'text-[var(--media-amber)]' : 'text-[var(--amber-text)]'
        }`}
      >
        {t('viewerOnlyDraw')}
      </span>
    );

  return (
    <div
      ref={wrapperRef}
      className={
        iosCinemaMode
          ? 'fixed inset-0 z-[70] flex h-dvh w-dvw flex-col bg-black'
          : inAnyFullscreen
            ? 'relative flex h-full w-full flex-col bg-black'
            : 'stage-shell apple-card relative flex h-full w-full flex-col overflow-hidden'
      }
    >
      {/* NORMAL MODE Top Bar */}
      {!inAnyFullscreen && (
        <>
          {activeKind !== 'none' && (
            <div className="stage-modes flex flex-wrap items-center justify-between gap-2 border-b border-[var(--separator)] bg-[var(--bg-cell)] px-3 py-2">
              {/* Apple Segmented Control: Control vs Annotate */}
              <div className="apple-segmented">
                <button
                  type="button"
                  aria-pressed={stageMode === 'control'}
                  onClick={() => onSetStageMode('control')}
                  className="apple-segmented-btn"
                >
                  <MousePointer2 className="h-3.5 w-3.5" />
                  <span>{t('controlMode')}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={stageMode === 'annotate'}
                  onClick={() => onSetStageMode('annotate')}
                  className="apple-segmented-btn"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>{t('annotateMode')}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--label-2)]">
                {(activeKind === 'mp4' || activeKind === 'document') && !localPreview && canDraw && !localDetached && (
                  <button
                    type="button"
                    onClick={() => enterLocalDetach({ switchToAnnotate: true })}
                    title={t('detachHint')}
                    className="apple-btn-tinted min-h-[32px] bg-[var(--amber-tint)] px-3 py-1 text-[12px] text-[var(--amber-text)]"
                  >
                    <Pause className="h-3 w-3" />
                    <span>{t('detachBtn')}</span>
                  </button>
                )}
                {(activeKind === 'image' || activeKind === 'mp4' || activeKind === 'document') && !localPreview && (
                  <button
                    type="button"
                    onClick={() => setShowSavedPins((v) => !v)}
                    title={t('toggleSavedPins')}
                    aria-label={t('toggleSavedPins')}
                    aria-pressed={showSavedPins}
                    className={`apple-btn-tinted min-h-[32px] px-3 py-1 text-[12px] ${
                      showSavedPins
                        ? 'bg-[var(--green-tint)] text-[var(--green-text)]'
                        : 'text-[var(--label-2)]'
                    }`}
                  >
                    {showSavedPins ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                    <span className="pin-count">
                      {t('notesTab')} ({visibleSavedAnnotations.length})
                    </span>
                  </button>
                )}
                {localPreview && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--amber-tint)] px-2.5 py-1 text-[11px] font-semibold text-[var(--amber-text)]">
                    <span>{t('localPreviewBadge')}</span>
                    {onCloseLocalPreview && (
                      <button
                        type="button"
                        onClick={onCloseLocalPreview}
                        aria-label={t('closePreviewBtn')}
                        title={t('closePreviewBtn')}
                        className="rounded-full p-0.5 hover:bg-[var(--fill)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                )}
                {activeKind === 'mp4' && !localPreview && (
                  <span className="hidden font-mono text-[11px] text-[var(--label-2)] sm:inline">
                    {t('syncDriftLabel')}: {driftMs > 0 ? `+${driftMs}` : driftMs}ms
                  </span>
                )}
              </div>
            </div>
          )}
          {activeKind !== 'none' && stageMode === 'annotate' && <div className="tool-shelf">{renderDrawingTools(false)}</div>}

          {/* Inline Browser URL Bar */}
          {activeKind === 'browser' && (
            <div className="browser-tools flex flex-wrap items-center gap-2 border-b border-[var(--separator)] bg-[var(--bg-2)] px-3 py-2 text-xs">
              <div className="browser-profile flex items-center gap-1.5 text-[var(--green-text)]" title={t('sharedBrowserLabel')}>
                <ShieldCheck className="h-3.5 w-3.5" />
              </div>

              <form onSubmit={handleSubmitInlineUrl} className="flex flex-1 items-center gap-1.5">
                <div className="relative flex-1">
                  <Globe className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--label-2)]" />
                  <input
                    type="text"
                    aria-label={t('urlPlaceholder')}
                    value={inlineUrl}
                    disabled={!canControl}
                    onChange={(e) => setInlineUrl(e.target.value)}
                    placeholder={t('urlPlaceholder')}
                    className="apple-field min-h-[34px] py-1 pl-8 pr-3 text-[16px] lg:text-xs"
                  />
                </div>
                {canControl ? (
                  <button
                    type="submit"
                    className="apple-btn-tinted min-h-[34px] bg-[var(--accent-tint)] px-3 py-1 text-xs text-[var(--accent-text)]"
                  >
                    {t('goBtn')}
                  </button>
                ) : (
                  <span className="flex items-center gap-1 rounded-full bg-[var(--fill-2)] px-2.5 py-1 text-[11px] font-medium text-[var(--label-2)]">
                    <Lock className="h-3 w-3" /> {t('viewOnlyBadge')}
                  </span>
                )}
              </form>

              {canControl && (
                <>
                  <div className="browser-actions flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => nekoRef.current?.triggerBrowserAction('back')}
                      aria-label="Quay lại trang trước"
                      title="Quay lại trang trước"
                      className="apple-icon-btn h-8 w-8"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nekoRef.current?.triggerBrowserAction('reload')}
                      aria-label="Tải lại trang"
                      title="Tải lại trang"
                      className="apple-icon-btn h-8 w-8"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nekoRef.current?.triggerBrowserAction('newTab')}
                      aria-label="Mở tab mới"
                      title="Mở tab mới"
                      className="apple-btn-tinted min-h-[32px] px-2.5 py-1 text-[12px]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Tab</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => nekoRef.current?.triggerBrowserAction('nextTab')}
                      aria-label="Chuyển sang tab kế tiếp"
                      title="Chuyển sang tab kế tiếp"
                      className="apple-icon-btn h-8 w-8"
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => nekoRef.current?.triggerBrowserAction('closeTab')}
                      aria-label="Đóng tab hiện tại"
                      title="Đóng tab hiện tại"
                      className="apple-icon-btn h-8 w-8 text-[var(--red-text)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setMobileKbOpen((k) => !k)}
                    aria-label={t('virtualKeyboard')}
                    aria-pressed={mobileKbOpen}
                    title="Bàn phím ảo (dùng trên điện thoại hoặc gõ tiếng Việt; trên máy tính gõ trực tiếp vào trình duyệt)"
                    className={`apple-btn-tinted min-h-[32px] px-2.5 py-1 text-[12px] ${
                      mobileKbOpen ? 'bg-[var(--blue-tint)] text-[var(--blue-text)]' : ''
                    }`}
                  >
                    <Keyboard className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{t('virtualKeyboard')}</span>
                  </button>
                </>
              )}

              {isHost && (
                <button
                  type="button"
                  onClick={() =>
                    void onStopNeko().catch((err: unknown) =>
                      setActionError(err instanceof Error ? err.message : 'Không thể dừng trình duyệt.')
                    )
                  }
                  aria-label={t('stopBrowser')}
                  title="Dừng container trình duyệt (giữ nguyên hồ sơ trên đĩa)"
                  className="apple-btn-tinted min-h-[32px] bg-[var(--red-tint)] px-2.5 py-1 text-[12px] text-[var(--red-text)]"
                >
                  <Square className="h-3 w-3" />
                  <span className="hidden sm:inline">{t('stopBrowser')}</span>
                </button>
              )}

              {inlineUrlError && (
                <span className="w-full text-[11px] font-medium text-[var(--red-text)]">
                  {inlineUrlError}
                </span>
              )}
            </div>
          )}
        </>
      )}

      {/* Main Content Stage + Annotation Canvas (Cinema black frame for high contrast in Light & Dark) */}
      <div
        ref={mediaContainerRef}
        className="relative flex flex-1 items-center justify-center overflow-hidden bg-black"
      >
        {activeKind === 'none' && (
          <div className="stage-welcome">
            {!inAnyFullscreen && (
              <button type="button" aria-label={t('fullscreenBtn')} title={t('fullscreenBtn')}
                className="welcome-expand" onClick={() => void toggleFullscreen()}>
                <Maximize2 size={19} />
              </button>
            )}
            <div className="my-auto px-4 py-6 text-center">
              <h3 className="text-2xl font-bold tracking-tight">{t('stageReadyTitle')}</h3>
              <p className="mx-auto mt-2 max-w-sm text-[15px]">
                {canControl ? t('stageHostHint') : t('stageGuestHint')}
              </p>
              {canControl && (
                <div className="stage-sources">
                  <button type="button" onClick={onSwitchSourceBrowser}>
                    <Globe aria-hidden="true" /> {t('openSharedBrowser')}
                  </button>
                  <button type="button" onClick={() => void onStartScreenShare('motion')}>
                    <MonitorUp aria-hidden="true" /> {t('screenShareBtn')}
                  </button>
                  {!inAnyFullscreen && isHost && (
                    <label className="cursor-pointer focus-within:outline">
                      <Upload aria-hidden="true" /> {t('uploadFile')}
                      <RoomFileInput roomId={roomId} onQueued={onOpenFiles} />
                    </label>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeKind === 'browser' && (
          <NekoViewport
            ref={nekoRef}
            quality={quality}
            onQuality={setLightStream}
            roomId={roomId}
            isHost={isHost}
            canControl={canControl}
            interactive={stageMode === 'control'}
            nekoStatus={nekoStatus}
            volume={volume}
            muted={muted}
            hideAddressBar={true}
            floatingAddressBarOpen={floatingUrlOpen}
            onCloseFloatingAddressBar={() => setFloatingUrlOpen(false)}
            mobileKeyboardOpen={mobileKbOpen}
            onCloseMobileKeyboard={() => setMobileKbOpen(false)}
            onMediaDimensions={handleMediaDimensions}
            onNavigateUrl={onNavigateNeko}
            onStopSession={onStopNeko}
            onStatsUpdate={onNekoStatsUpdate}
            onSyncNekoStatus={onSyncNekoStatus}
          />
        )}

        {activeKind === 'image' && mediaUrl && (
          <img
            ref={imgRef}
            src={mediaUrl}
            alt={localPreview?.name ?? currentMedia?.originalName ?? 'Ảnh đang chiếu'}
            onLoad={(e) => {
              const img = e.currentTarget;
              handleMediaDimensions(img.naturalWidth, img.naturalHeight);
            }}
            className="h-full w-full select-none object-contain"
            draggable={false}
          />
        )}

        {activeKind === 'document' && docPageUrl && (
          <img
            ref={imgRef}
            src={docPageUrl}
            alt={`${currentMedia?.originalName ?? 'Document'} — ${t('docPageLabel')} ${effectiveDocPage}`}
            onLoad={(e) => {
              const img = e.currentTarget;
              handleMediaDimensions(img.naturalWidth, img.naturalHeight);
            }}
            className="h-full w-full select-none object-contain"
            draggable={false}
          />
        )}

        {activeKind === 'screenshare' && (
          <div className="relative flex h-full w-full items-center justify-center bg-black">
            <video
              ref={screenVideoRef}
              autoPlay
              playsInline
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  handleMediaDimensions(v.videoWidth, v.videoHeight);
                }
              }}
              onResize={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  handleMediaDimensions(v.videoWidth, v.videoHeight);
                }
              }}
              className="h-full w-full object-contain"
            />

            {!screenStream && (
              <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/75 px-4 text-center">
                <Loader2 className="h-6 w-6 animate-spin text-[var(--media-blue)]" />
                <p className="text-xs font-medium text-[var(--media-label)]">{t('screenShareWaiting')}</p>
              </div>
            )}

            {screenShare.active && (
              <div className="apple-glass-clear absolute left-3 top-3 z-20 flex items-center gap-2 rounded-full px-3 py-1 text-[11px] text-[var(--media-label)]">
                <MonitorUp className="h-4 w-4 text-[var(--media-blue)]" />
                <span>
                  {screenShare.sharerName}: {t('screenSharingBy')}
                </span>
                {(isScreenSharer || isHost) && (
                  <button
                    type="button"
                    onClick={onStopScreenShare}
                    className="hud-btn hud-btn-label hud-btn-danger ml-1 text-[11px]"
                  >
                    {t('screenShareStopBtn')}
                  </button>
                )}
              </div>
            )}

            {screenAutoplayMuted && !isScreenSharer && (
              <button
                type="button"
                onClick={async () => {
                  setScreenAutoplayMuted(false);
                  const sv = screenVideoRef.current;
                  if (sv) {
                    sv.muted = muted;
                    sv.volume = muted ? 0 : volume;
                    await sv.play().catch(() => {});
                  }
                }}
                className="hud-btn hud-btn-label hud-btn-prominent absolute bottom-20 left-4 z-30 shadow-xl"
              >
                <Volume2 className="h-4 w-4" /> {t('unmuteScreenBtn')}
              </button>
            )}
          </div>
        )}

        {activeKind === 'mp4' && mediaUrl && (
          <>
            <video
              ref={videoRef}
              src={mediaUrl}
              muted={muted}
              controls={Boolean(localPreview)}
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                v.volume = muted ? 0 : volume;
                v.muted = muted;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  handleMediaDimensions(v.videoWidth, v.videoHeight);
                }
                setDuration(Number.isFinite(v.duration) ? v.duration : 0);
              }}
              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
              onPlay={() => setLocalVideoPaused(false)}
              onPause={() => setLocalVideoPaused(true)}
              onEnded={(e) => {
                setLocalVideoPaused(true);
                const v = e.currentTarget;
                const endPos =
                  Number.isFinite(v.duration) && v.duration > 0 ? v.duration : v.currentTime;
                setCurrentTime(endPos);
                if (!localDetached && !localPreview && canControl && !playback.paused) {
                  onPlaybackCommand('pause', endPos);
                }
              }}
              onCanPlay={handleRecoveredFromWaiting}
              onError={() => setMp4Error(t('mp4DecodeError'))}
              className="h-full w-full object-contain"
            />

            {autoplayBlocked && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--media-dim)] backdrop-blur-sm">
                <button
                  type="button"
                  onClick={() => void handleJoinPlayback()}
                  className="hud-btn hud-btn-label hud-btn-prominent min-h-[44px] px-5 text-sm shadow-xl"
                >
                  <Play className="h-4 w-4 fill-current" />
                  {t('tapSyncPlayBtn')}
                </button>
              </div>
            )}

            {mp4Error && (
              <div
                role="alert"
                className="apple-glass-clear absolute inset-x-6 bottom-16 z-30 mx-auto max-w-lg rounded-[14px] p-3 text-xs text-[var(--media-label)]"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--media-red)]" />
                  <span>{mp4Error}</span>
                </div>
              </div>
            )}
          </>
        )}

        {/* Shared Coordinate Annotation Overlay */}
        {activeKind !== 'none' && (
          <AnnotationCanvas
            containerRef={mediaContainerRef}
            mediaWidth={mediaDim.w}
            mediaHeight={mediaDim.h}
            stageMode={stageMode}
            canDraw={canDraw}
            drawTool={drawTool}
            drawColor={drawColor}
            drawWidth={drawWidth}
            liveStrokes={effectiveStrokes}
            savedAnnotations={visibleSavedAnnotations}
            showSavedAnnotations={showSavedPins}
            highlightedAnnotationId={activeHighlightId}
            onSelectSavedAnnotation={(ann) => {
              setSelectedStageAnnId((prev) => {
                if (prev === ann.id) {
                  onClearFocusedAnnotation();
                  return null;
                }
                return ann.id;
              });
            }}
            remoteLasers={remoteLasers}
            onLaserMove={onLaserMove}
            onLaserEnd={onLaserEnd}
            onCommitStroke={handleStageCommitStroke}
          />
        )}

        {/* LOCAL DETACH ("Tách nhịp để ghi chú") + 1-Click Catch-Up + Invite Host Banner (Layer 2 Clear Glass) */}
        {localDetached && (activeKind === 'mp4' || activeKind === 'document') && !localPreview && (
          <div
            className={`apple-glass-clear pointer-events-auto absolute left-1/2 z-[28] flex max-w-[95%] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-full px-3.5 py-1.5 text-xs ${
              inAnyFullscreen && !hudCollapsed ? 'top-16' : 'top-3'
            }`}
          >
            <span className="flex items-center gap-1.5 font-medium text-[var(--media-amber)]">
              <Pause className="h-4 w-4" />
              {activeKind === 'mp4'
                ? `${t('detachedVideoAt')} ${formatTime(currentTime)} · ${t('roomLiveAt')} ${formatTime(liveTargetSec)}`
                : `${t('detachedDocAt')} ${effectiveDocPage} · ${t('roomLiveAt')} ${t('docPageLabel')} ${presenterDocPage}`}
            </span>
            {!canControl && currentMedia && (
              <button
                type="button"
                disabled={sendingProposal}
                onClick={() => void handleSendDetachedProposal()}
                className={`hud-btn hud-btn-label text-[11px] ${
                  myPendingProposal
                    ? 'text-[var(--media-blue)]'
                    : 'bg-[var(--media-blue-fill)] text-white hover:brightness-110'
                }`}
              >
                <Share2 className="h-4 w-4" />
                <span>
                  {myPendingProposal
                    ? t('proposalSentLabel')
                    : activeKind === 'document'
                      ? t('proposePageBtn')
                      : t('proposeMomentBtn')}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCatchUpLive}
              className="hud-btn hud-btn-label bg-[var(--media-green-fill)] text-[11px] text-white hover:brightness-110"
            >
              <Zap className="h-4 w-4 fill-current" />
              <span>{t('catchUpLiveBtn')}</span>
            </button>
          </div>
        )}

        {/* VIEWER PROPOSAL FEEDBACK TOAST */}
        {proposalToast && (
          <div
            className={`apple-glass-clear pointer-events-none absolute left-1/2 top-14 z-[29] -translate-x-1/2 rounded-full px-4 py-2 text-xs font-semibold ${
              proposalToast.accept ? 'ring-1 ring-[var(--media-green)]' : ''
            }`}
          >
            {proposalToast.text}
          </div>
        )}

        {/* HOST / CONTROLLER INCOMING VIEW INVITATIONS (Layer 2 Glass Card) */}
        {canControl && viewProposals.length > 0 && (
          <div className="pointer-events-auto absolute right-3 top-3 z-[29] flex w-72 max-w-[calc(100%-1.5rem)] flex-col gap-2">
            {viewProposals.map((p) => (
              <div
                key={p.id}
                className="apple-glass rounded-[18px] p-3.5 text-xs"
              >
                <p className="font-semibold text-[var(--label)]">
                  <span className="text-[var(--blue-text)]">{p.requesterName}</span>{' '}
                  {t('proposalBannerTitle')}{' '}
                  <span className="font-mono text-[var(--accent-text)]">
                    {p.sourceType === 'document'
                      ? `${t('docPageLabel')} ${p.positionSec ?? 1}`
                      : p.sourceType === 'mp4'
                        ? formatTime(p.positionSec ?? 0)
                        : p.mediaName ?? 'Ảnh'}
                  </span>
                </p>
                {p.mediaName && (
                  <p className="mt-0.5 truncate text-[11px] text-[var(--label-2)]">
                    {p.mediaName}
                  </p>
                )}
                {p.note && (
                  <p className="mt-1.5 line-clamp-2 rounded-[10px] bg-[var(--fill-2)] px-2.5 py-1.5 text-[11px] italic text-[var(--label)]">
                    “{p.note}”
                  </p>
                )}
                <div className="mt-2.5 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void onResolveProposal(p.id, true).catch((err: unknown) =>
                        setActionError(err instanceof Error ? err.message : 'Không thể xử lý lời mời xem.')
                      )
                    }
                    className="apple-btn-prominent min-h-[32px] flex-1 bg-[var(--media-green-fill)] px-3 py-1 text-[11px]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>{t('proposalAcceptBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onResolveProposal(p.id, false).catch((err: unknown) =>
                        setActionError(err instanceof Error ? err.message : 'Không thể xử lý lời mời xem.')
                      )
                    }
                    className="apple-btn-tinted min-h-[32px] px-3 py-1 text-[11px]"
                  >
                    {t('proposalDeclineBtn')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Floating Active Annotation Thread Card (Layer 2 Liquid Glass Popover) */}
        {selectedStageAnn && !saveOpen && !(inAnyFullscreen && hudCollapsed) && (
          <div className="note-thread apple-glass pointer-events-auto absolute bottom-16 left-3 z-[28] w-72 max-w-[calc(100%-1.5rem)] rounded-[18px] p-3.5 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full bg-[var(--accent-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]">
                  {t(`cat_${selectedStageAnn.category ?? 'feedback'}`)}
                </span>
                <span className="font-semibold text-[var(--label)]">
                  {selectedStageAnn.authorName}
                </span>
                {selectedStageAnn.resolved && (
                  <span className="rounded-full bg-[var(--green-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--green-text)]">
                    ✓ {t('resolvedBadge')}
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label="Đóng thẻ ghi chú"
                onClick={() => {
                  setSelectedStageAnnId(null);
                  onClearFocusedAnnotation();
                }}
                className="rounded-full p-1 text-[var(--label-2)] hover:bg-[var(--fill-2)] hover:text-[var(--label)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-1.5 text-[13px] font-medium text-[var(--label)]">
              {selectedStageAnn.message}
            </p>

            {selectedStageAnn.replies.length > 0 && (
              <div className="mt-2 max-h-24 space-y-1 overflow-y-auto border-t border-[var(--separator)] pt-1.5">
                {selectedStageAnn.replies.map((rep) => (
                  <div key={rep.id} className="rounded-[10px] bg-[var(--fill-2)] px-2.5 py-1 text-[11px]">
                    <span className="font-semibold text-[var(--blue-text)]">
                      {rep.authorName}:{' '}
                    </span>
                    <span className="text-[var(--label)]">{rep.message}</span>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleSubmitStageReply} className="mt-2 flex items-center gap-1.5">
              <input
                type="text"
                value={stageReplyDraft}
                onChange={(e) => setStageReplyDraft(e.target.value)}
                placeholder={t('replyPlaceholder')}
                className="apple-field min-h-[32px] px-2.5 py-1 text-[16px] lg:text-[12px]"
              />
              <button
                type="submit"
                aria-label="Gửi phản hồi"
                disabled={!stageReplyDraft.trim() || sendingStageReply}
                className="apple-btn-prominent min-h-[32px] w-8 shrink-0 p-0"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>

            {(isHost || selectedStageAnn.authorKey === currentMemberKey) && (
              <button
                type="button"
                onClick={() =>
                  void onUpdateAnnotation(selectedStageAnn.id, {
                    resolved: !selectedStageAnn.resolved,
                  }).catch((err: unknown) =>
                    setActionError(err instanceof Error ? err.message : 'Không thể cập nhật ghi chú.')
                  )
                }
                className={`mt-2 flex w-full items-center justify-center gap-1 rounded-full py-1.5 text-[11px] font-semibold ${
                  selectedStageAnn.resolved
                    ? 'bg-[var(--fill-2)] text-[var(--label-2)] hover:bg-[var(--fill)]'
                    : 'bg-[var(--green-tint)] text-[var(--green-text)]'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>
                  {selectedStageAnn.resolved ? t('reopenNoteBtn') : t('resolveNoteBtn')}
                </span>
              </button>
            )}

            {!canControl && (activeKind === 'image' || activeKind === 'mp4' || activeKind === 'document') && (
              <button
                type="button"
                disabled={sendingProposal}
                onClick={async () => {
                  if (sendingProposal) return;
                  setSendingProposal(true);
                  try {
                    await onProposeView({
                      sourceType: activeKind,
                      mediaId: selectedStageAnn.mediaId ?? currentMedia?.id ?? null,
                      positionSec:
                        selectedStageAnn.timestampSec ??
                        (activeKind === 'document' ? effectiveDocPage : null),
                      annotationId: selectedStageAnn.id,
                      note: selectedStageAnn.message,
                    });
                  } catch (err: unknown) {
                    setActionError(err instanceof Error ? err.message : 'Không thể gửi lời mời xem.');
                  } finally {
                    setSendingProposal(false);
                  }
                }}
                className="mt-1.5 flex w-full items-center justify-center gap-1 rounded-full bg-[var(--blue-tint)] py-1.5 text-[11px] font-semibold text-[var(--blue-text)] disabled:opacity-50"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>{t('proposeNoteBtn')}</span>
              </button>
            )}
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="apple-glass-clear pointer-events-none absolute bottom-16 left-1/2 z-[32] -translate-x-1/2 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--red)] ring-1 ring-[var(--red)]/40"
          >
            {actionError}
          </div>
        )}

        {/* Floating Emoji Reactions */}
        {showReactions && reactions.length > 0 && (
          <div className="pointer-events-none absolute bottom-14 right-4 z-30 flex flex-col items-end gap-1.5">
            {reactions.slice(-6).map((r) => (
              <div
                key={r.id}
                className="apple-glass-clear flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs"
              >
                <span className="text-base leading-none">{r.emoji}</span>
                <span className="text-[11px] font-medium text-[var(--media-label-2)]">{r.authorName}</span>
              </div>
            ))}
          </div>
        )}

        {/* FULLSCREEN FLOATING INTERACTIVE HUD (Layer 2 Clear Glass) */}
        {inAnyFullscreen && (
          <>
            {hudCollapsed ? (
              <button
                type="button"
                className="hud-restore"
                onClick={() => setHudCollapsed(false)}
                aria-label={lang === 'vi' ? 'Mở bảng điều khiển' : 'Show controls'}
              >
                <span><SlidersHorizontal size={15} aria-hidden="true" /></span>
              </button>
            ) : (
              <>
                {/* Top Floating Fullscreen Bar */}
                <div
                  style={{
                    top: 'max(0.5rem, env(safe-area-inset-top))',
                    left: 'max(0.5rem, env(safe-area-inset-left))',
                    right: 'max(0.5rem, env(safe-area-inset-right))',
                  }}
                  className="pointer-events-none absolute z-30 flex flex-col items-center gap-1.5"
                >
                  <div className="cinema-bar apple-glass-clear pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs">
                    <div className="flex items-center gap-0.5 rounded-full bg-[var(--media-fill)] p-0.5">
                      <button
                        type="button"
                        aria-pressed={stageMode === 'control'}
                        onClick={() => onSetStageMode('control')}
                        className="hud-btn hud-btn-label text-[11px]"
                      >
                        <MousePointer2 className="h-4 w-4" /> <span className="cinema-label">{t('controlMode')}</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={stageMode === 'annotate'}
                        onClick={() => onSetStageMode('annotate')}
                        className="hud-btn hud-btn-label text-[11px]"
                      >
                        <Pencil className="h-4 w-4" /> <span className="cinema-label">{t('annotateMode')}</span>
                      </button>
                    </div>

                    {activeKind === 'browser' && canControl && (
                      <>
                        <button
                          type="button"
                          onClick={() => nekoRef.current?.triggerBrowserAction('back')}
                          aria-label="Quay lại trang trước"
                          className="hud-btn"
                        >
                          <ArrowLeft className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => nekoRef.current?.triggerBrowserAction('newTab')}
                          aria-label="Mở tab mới"
                          className="hud-btn hud-btn-label text-[11px]"
                        >
                          <Plus className="h-4 w-4" /> <span className="cinema-label">Tab</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => nekoRef.current?.triggerBrowserAction('nextTab')}
                          aria-label="Chuyển sang tab kế tiếp"
                          className="hud-btn"
                        >
                          <ArrowLeftRight className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => nekoRef.current?.triggerBrowserAction('closeTab')}
                          aria-label="Đóng tab"
                          className="hud-btn hud-btn-danger"
                        >
                          <X className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-pressed={floatingUrlOpen}
                          onClick={() => {
                            setFloatingUrlOpen((v) => !v);
                            setMobileKbOpen(false);
                          }}
                          className="hud-btn hud-btn-label text-[11px]"
                        >
                          <Globe className="h-4 w-4" /> <span className="cinema-label">URL</span>
                        </button>
                        <button
                          type="button"
                          aria-pressed={mobileKbOpen}
                          onClick={() => {
                            setMobileKbOpen((v) => !v);
                            setFloatingUrlOpen(false);
                          }}
                          className="hud-btn hud-btn-label text-[11px]"
                        >
                          <Keyboard className="h-4 w-4" /> <span className="cinema-label">{t('kbShortBtn')}</span>
                        </button>
                      </>
                    )}

                    {(activeKind === 'mp4' || activeKind === 'document') && !localPreview && canDraw && !localDetached && (
                      <button
                        type="button"
                        onClick={() => enterLocalDetach({ switchToAnnotate: true })}
                        className="hud-btn hud-btn-label text-[11px] text-[var(--media-amber)]"
                      >
                        <Pause className="h-4 w-4" /> {t('detachShort')}
                      </button>
                    )}

                    {(activeKind === 'image' || activeKind === 'mp4' || activeKind === 'document') && !localPreview && (
                      <button
                        type="button"
                        onClick={() => setShowSavedPins((v) => !v)}
                        aria-label={t('toggleSavedPins')}
                        aria-pressed={showSavedPins}
                        className="hud-btn"
                      >
                        {showSavedPins ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setMuted((m) => !m)}
                      aria-label={muted ? 'Bật tiếng' : 'Tắt tiếng'}
                      aria-pressed={muted || volume === 0}
                      className="hud-btn"
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="h-4 w-4" />
                      ) : (
                        <Volume2 className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setFloatingUrlOpen(false);
                        setMobileKbOpen(false);
                        setHudCollapsed(true);
                      }}
                      aria-label={lang === 'vi' ? 'Ẩn thanh công cụ' : 'Hide controls'}
                      className="hud-btn"
                    >
                      <EyeOff className="h-4 w-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      className="hud-btn hud-btn-label hud-btn-danger text-[11px]"
                    >
                      <Minimize2 className="h-4 w-4" /> <span className="cinema-label">{t('exitFullscreenBtn')}</span>
                    </button>
                  </div>

                  {iosCinemaMode && isIosNonStandalone && !iosTipDismissed && (
                    <div className="apple-glass-clear pointer-events-auto flex items-center gap-2 rounded-full px-3.5 py-1 text-[11px]">
                      <span>
                        {t('iosToolbarTipPrefix')}{' '}
                        <strong className="text-[var(--media-label)]">{t('iosToolbarTipHighlight')}</strong>{' '}
                        {t('iosToolbarTipSuffix')}
                      </span>
                      <button
                        type="button"
                        aria-label="Đóng mẹo"
                        onClick={() => setIosTipDismissed(true)}
                        className="text-[var(--media-label-2)] hover:text-[var(--media-label)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Bottom Floating Drawing Dock / MP4 Scrubber / Document Pager */}
                {(stageMode === 'annotate' ||
                  (activeKind === 'mp4' && !localPreview) ||
                  activeKind === 'document') && (
                  <div
                    style={{
                      bottom: 'max(0.75rem, env(safe-area-inset-bottom))',
                      left: 'max(0.5rem, env(safe-area-inset-left))',
                      right: 'max(0.5rem, env(safe-area-inset-right))',
                    }}
                    className="pointer-events-none absolute z-30 flex flex-col items-center gap-2"
                  >
                    {stageMode === 'annotate' && (
                      <div className="apple-glass-clear cinema-shelf pointer-events-auto rounded-[20px]">
                        {renderDrawingTools(true)}
                      </div>
                    )}

                    {activeKind === 'document' && stageMode === 'control' && (
                      <div className="apple-glass-clear pointer-events-auto flex items-center gap-2 rounded-full px-3 py-1.5 text-xs">
                        <button
                          type="button"
                          disabled={effectiveDocPage <= 1}
                          onClick={() => handleDocStep(-1)}
                          aria-label={t('docPrevPage')}
                          className="hud-btn"
                        >
                          <ChevronLeft className="h-4 w-4" />
                        </button>
                        <span className="font-mono text-xs font-semibold text-[var(--media-label)]">
                          {t('docPageLabel')} {effectiveDocPage} / {totalDocPages}
                        </span>
                        <button
                          type="button"
                          disabled={effectiveDocPage >= totalDocPages}
                          onClick={() => handleDocStep(1)}
                          aria-label={t('docNextPage')}
                          className="hud-btn"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {activeKind === 'mp4' && !localPreview && stageMode === 'control' && (
                      <div className="apple-glass-clear pointer-events-auto flex w-full max-w-xl items-center gap-2.5 rounded-full px-3 py-1.5 text-xs">
                        <button
                          type="button"
                          onClick={handleToggleMp4PlayPause}
                          aria-label={effectiveMp4Paused ? 'Phát' : 'Tạm dừng'}
                          className="hud-btn hud-btn-prominent"
                        >
                          {effectiveMp4Paused ? (
                            <Play className="h-4 w-4 fill-current" />
                          ) : (
                            <Pause className="h-4 w-4 fill-current" />
                          )}
                        </button>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--media-label-2)]">
                          {formatTime(currentTime)} / {formatTime(duration)}
                        </span>
                        <input
                          type="range"
                          min={0}
                          aria-label={t('videoPosition')}
                          max={duration || 100}
                          step={0.1}
                          value={Math.min(currentTime, duration || 100)}
                          disabled={duration <= 0}
                          onChange={(e) => handleMp4Scrub(Number(e.target.value))}
                          className="h-1.5 w-full cursor-pointer accent-[var(--accent-fill)]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* Save Annotation Sheet Modal (Content Layer Card) */}
        {saveOpen && (
          <Sheet titleId="note-title" className="note-sheet" onDismiss={() => !savingNote && setSaveOpen(false)}>
            <form onSubmit={handleConfirmSaveNote}>
              <h4 id="note-title">
                {t('saveNoteTitle')}{' '}
                {activeKind === 'mp4'
                  ? `(${formatTime(currentTime)})`
                  : activeKind === 'document'
                    ? `(${t('docPageLabel')} ${effectiveDocPage})`
                    : ''}
              </h4>
              <p className="mt-1 text-[13px] text-[var(--label-2)]">
                {t('saveNoteDesc')}
              </p>

              <div className="mt-3 grid grid-cols-2 gap-2">
                {(['feedback', 'question', 'issue', 'highlight'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={noteCategory === cat}
                    onClick={() => setNoteCategory(cat)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                      noteCategory === cat
                        ? 'bg-[var(--accent-tint)] text-[var(--accent-text)] ring-1 ring-[var(--accent)]'
                        : 'bg-[var(--fill-2)] text-[var(--label-2)] hover:bg-[var(--fill)]'
                    }`}
                  >
                    {t(`cat_${cat}`)}
                  </button>
                ))}
              </div>

              <textarea
                aria-label={t('saveNotePlaceholder')}
                data-initial-focus
                rows={3}
                value={noteMessage}
                onChange={(e) => setNoteMessage(e.target.value)}
                placeholder={t('saveNotePlaceholder')}
                className="apple-field mt-3 h-auto py-2.5 text-[16px] lg:text-sm"
                autoFocus
              />

              {localDetached && (
                <label className="mt-3 flex cursor-pointer items-center gap-2 text-[13px] text-[var(--label-2)]">
                  <input
                    type="checkbox"
                    checked={autoCatchUpAfterSave}
                    onChange={(e) => setAutoCatchUpAfterSave(e.target.checked)}
                    className="h-4 w-4 accent-[var(--green)]"
                  />
                  <span>{t('autoCatchUpCheckbox')}</span>
                </label>
              )}

              {noteError && (
                <p className="mt-2 text-[13px] font-medium text-[var(--red-text)]">{noteError}</p>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaveOpen(false)}
                  className="apple-btn-tinted px-4 text-xs"
                >
                  {t('cancelBtn')}
                </button>
                <button
                  type="submit"
                  disabled={savingNote}
                  className="apple-btn-prominent px-5 text-xs"
                >
                  {savingNote ? t('savingBtn') : t('saveNoteBtn')}
                </button>
              </div>
            </form>
          </Sheet>
        )}
      </div>

      {/* NORMAL MODE Bottom Stage Controls */}
      {!inAnyFullscreen && activeKind !== 'none' && (
        <div data-source={activeKind} className="stage-playback flex flex-wrap items-center justify-between gap-3 border-t border-[var(--separator)] bg-[var(--bg-cell)] px-3 py-2 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {activeKind === 'mp4' && !localPreview && (
              <>
                <button
                  type="button"
                  onClick={handleToggleMp4PlayPause}
                  aria-label={effectiveMp4Paused ? 'Phát' : 'Tạm dừng'}
                  title={
                    localDetached || !canControl
                      ? t('localPlaybackTooltip')
                      : 'Phát / Tạm dừng đồng bộ'
                  }
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white ${
                    localDetached ? 'bg-[var(--amber-text)]' : 'bg-[var(--accent-fill)]'
                  }`}
                >
                  {effectiveMp4Paused ? (
                    <Play className="h-4 w-4 fill-current" />
                  ) : (
                    <Pause className="h-4 w-4 fill-current" />
                  )}
                </button>

                <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--label-2)]">
                  {formatTime(currentTime)} / {formatTime(duration)}
                </span>

                <div className="relative flex flex-1 items-center">
                  <input
                    type="range"
                    min={0}
                    aria-label={t('videoPosition')}
                    max={duration || 100}
                    step={0.1}
                    value={Math.min(currentTime, duration || 100)}
                    disabled={duration <= 0}
                    onChange={(e) => handleMp4Scrub(Number(e.target.value))}
                    className="h-1.5 w-full cursor-pointer accent-[var(--accent-fill)]"
                  />
                  {duration > 0 &&
                    mp4Annotations.map((ann) => (
                      <button
                        key={ann.id}
                        type="button"
                        onClick={() => handleTimelineAnnotationClick(ann)}
                        aria-label={`${formatTime(ann.timestampSec ?? 0)} — ${ann.message}`}
                        title={`${formatTime(ann.timestampSec ?? 0)} — ${ann.message}`}
                        style={{
                          left: `${Math.min(98, Math.max(2, ((ann.timestampSec ?? 0) / duration) * 100))}%`,
                        }}
                        className={`absolute -top-1.5 h-3 w-2 -translate-x-1/2 rounded-full ring-2 ring-[var(--bg-cell)] hover:scale-125 ${
                          ann.resolved ? 'bg-[var(--label-3)]' : 'bg-[var(--green)]'
                        }`}
                      />
                    ))}
                </div>
              </>
            )}

            {activeKind === 'image' && (
              <div className="flex items-center gap-2 text-[var(--label)]">
                <ImageIcon className="h-4 w-4 text-[var(--blue-text)]" />
                <span className="truncate font-medium">
                  {localPreview?.name ?? currentMedia?.originalName}
                </span>
              </div>
            )}

            {activeKind === 'document' && currentMedia && (
              <div className="flex flex-1 items-center gap-2 text-[var(--label)]">
                <FileText className="h-4 w-4 shrink-0 text-[var(--amber-text)]" />
                <span className="hidden max-w-[160px] truncate font-medium sm:inline">
                  {currentMedia.originalName}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={effectiveDocPage <= 1}
                    onClick={() => handleDocStep(-1)}
                    aria-label={t('docPrevPage')}
                    title={t('docPrevPage')}
                    className="apple-btn-tinted min-h-[30px] px-2 py-1"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="font-mono text-[12px] font-semibold">
                    {t('docPageLabel')} {effectiveDocPage} / {totalDocPages}
                  </span>
                  <button
                    type="button"
                    disabled={effectiveDocPage >= totalDocPages}
                    onClick={() => handleDocStep(1)}
                    aria-label={t('docNextPage')}
                    title={t('docNextPage')}
                    className="apple-btn-tinted min-h-[30px] px-2 py-1"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {activeKind === 'screenshare' && (
              <div className="flex items-center gap-2 text-[var(--label)]">
                <MonitorUp className="h-4 w-4 text-[var(--blue-text)]" />
                <span className="truncate font-medium">
                  {screenShare.sharerName
                    ? `${screenShare.sharerName} · ${t('screenSharingBy')}`
                    : t('screenShareBtn')}
                </span>
              </div>
            )}

            {activeKind === 'browser' && (
              <div className="flex items-center gap-2 text-[var(--label-2)]">
                <Globe className="h-4 w-4 text-[var(--green-text)]" />
                <span className="truncate font-medium">{t('sharedBrowserLabel')}</span>
              </div>
            )}
          </div>

          {/* Volume, Mute & Fullscreen */}
          <div className="flex items-center gap-2">
            {activeKind === 'browser' && lightStream !== null && (
              <select aria-label={lang === 'vi' ? 'Chất lượng video' : 'Video quality'}
                className="stream-quality" value={quality}
                onChange={(e) => setQuality(e.target.value as Quality)}>
                <option value="auto">{lang === 'vi' ? 'Tự động' : 'Auto'} · {lightStream ? '432p' : '720p'}</option>
                <option value="mobile">{lang === 'vi' ? 'Mạng yếu' : 'Data saver'} · 432p</option>
                <option value="main">HD · 720p</option>
              </select>
            )}
            {['browser', 'mp4', 'screenshare'].includes(activeKind) && (
              <>
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? 'Bật âm thanh' : 'Tắt âm thanh'}
                  title={muted ? 'Bật âm thanh' : 'Tắt âm thanh'}
                  className="apple-btn-tinted min-h-[32px] px-2 py-1"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4 text-[var(--red-text)]" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-[var(--label)]" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    if (v > 0 && muted) setMuted(false);
                  }}
                  aria-label="Âm lượng"
                  className="hidden h-1.5 w-20 cursor-pointer accent-[var(--accent-fill)] sm:block"
                />
              </>
            )}
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-label={t('fullscreenBtn')}
              title="Toàn màn hình (giữ nguyên lớp vẽ & công cụ nổi)"
              className="apple-btn-tinted min-h-[32px] px-3 py-1 text-xs"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('fullscreenBtn')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
