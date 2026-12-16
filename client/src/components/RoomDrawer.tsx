import { RoomFileInput } from './RoomFileInput.js';
import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileImage,
  FileText,
  FileVideo,
  Globe,
  HardDrive,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MousePointerClick,
  Pause,
  Pencil,
  Phone,
  PhoneOff,
  Play,
  RotateCcw,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  Send,
  Share2,
  Trash2,
  Upload,
  Users,
  UserX,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type {
  AnnotationCategory,
  CallParticipant,
  ChatMessage,
  MediaAsset,
  QuotaInfo,
  RoomMember,
  SavedAnnotation,
  ScreenShareState,
  StageSourceType,
  Stroke,
  WebRtcStatsSnapshot,
} from '@fauve/shared';
import { useUploadStore, type UploadQueueItem } from '../stores/uploadStore.js';
import type { ClockSyncMetrics } from '../hooks/useClockSync.js';
import { useT } from '../i18n/translations.js';
import { initialsOf, inkStyle } from '../lib/ink.js';

export interface LaserLatencySummary {
  count: number;
  avgMs: number;
  p95Ms: number;
}

export type RoomTab = 'annotations' | 'media' | 'chat' | 'members';

interface Props {
  tab: RoomTab;
  setTab: (tab: RoomTab) => void;
  onOpenTab: (tab: RoomTab) => void;
  open: boolean;
  onClose: () => void;
  roomId: string;
  isHost: boolean;
  canControl: boolean;
  canDraw: boolean;
  currentMemberKey: string;
  currentMediaId: string | null;
  currentSourceType: string;
  mediaAssets: MediaAsset[];
  annotations: SavedAnnotation[];
  messages: ChatMessage[];
  members: RoomMember[];
  quota: QuotaInfo | null;
  clockMetrics: ClockSyncMetrics;
  driftMs: number;
  nekoActive: boolean;
  nekoStats: WebRtcStatsSnapshot | null;
  laserMetrics: LaserLatencySummary;
  showReactions: boolean;
  screenShare: ScreenShareState;
  screenShareError: string | null;
  onStartScreenShare: (preset: 'motion' | 'detail') => Promise<void>;
  onStopScreenShare: () => void;
  callJoined: boolean;
  callAudioEnabled: boolean;
  callVideoEnabled: boolean;
  callParticipants: CallParticipant[];
  onJoinCall: (withVideo: boolean) => Promise<void>;
  onLeaveCall: () => void;
  onToggleMic: () => void;
  onToggleCamera: () => Promise<void>;
  onResetRoomBrowser: () => Promise<void>;
  onToggleShowReactions: () => void;
  onSelectSource: (sourceType: StageSourceType, mediaId?: string) => void;
  onPreviewLocalUpload: (item: UploadQueueItem) => void;
  onJumpAnnotation: (annotationId: string) => void;
  onLocalInspectAnnotation: (annotation: SavedAnnotation) => void;
  onProposeView: (opts: {
    sourceType: 'image' | 'mp4' | 'document';
    mediaId: string | null;
    positionSec: number | null;
    annotationId?: string | null;
    note?: string | null;
  }) => Promise<void>;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { resolved?: boolean; category?: AnnotationCategory },
  ) => Promise<void>;
  onReplyAnnotation: (annotationId: string, message: string) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
  onDeleteMedia: (mediaId: string) => Promise<void>;
  onTogglePermission: (memberKey: string, patch: { canDraw?: boolean; canControl?: boolean }) => void;
  onKickMember: (memberKey: string) => Promise<void>;
  onSendChat: (content: string) => Promise<void>;
  onSendReaction: (emoji: string) => void;
}

const REACTION_EMOJIS = ['❤️', '😂', '🔥', '👏', '😮', '👍'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatAnnotationBadge(
  ann: SavedAnnotation,
  mediaAssets: MediaAsset[],
  pageLabel: string,
  imageFrameLabel: string,
): string {
  if (ann.timestampSec === null) return imageFrameLabel;
  const asset = ann.mediaId ? mediaAssets.find((m) => m.id === ann.mediaId) : undefined;
  if (asset?.kind === 'document') {
    return `${pageLabel} ${Math.max(1, Math.round(ann.timestampSec))}`;
  }
  const s = Math.max(0, Math.floor(ann.timestampSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function MiniStrokePreview({ annotation }: { annotation: SavedAnnotation }) {
  const [ratio, setRatio] = useState<number>();
  const { strokes, previewUrl, message } = annotation;
  return (
    <span className="note-preview">
      <img
        src={previewUrl ?? undefined}
        alt={message}
        className="h-full w-full object-contain"
        onLoad={({ currentTarget }) =>
          setRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)
        }
      />
      {ratio && (
        <svg
          style={{
            aspectRatio: ratio,
            width: ratio >= 16 / 9 ? '100%' : 'auto',
            height: ratio >= 16 / 9 ? 'auto' : '100%',
          }}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 m-auto"
        >
          {strokes.map((st) => {
            if (st.points.length === 0) return null;
            if (st.tool === 'rect') {
              const p0 = st.points[0];
              const p1 = st.points[st.points.length - 1];
              const x = Math.min(p0.x, p1.x) * 100;
              const y = Math.min(p0.y, p1.y) * 100;
              const w = Math.abs(p1.x - p0.x) * 100;
              const h = Math.abs(p1.y - p0.y) * 100;
              return (
                <rect
                  key={st.id}
                  x={x}
                  y={y}
                  width={Math.max(2, w)}
                  height={Math.max(2, h)}
                  fill={st.color}
                  fillOpacity={0.12}
                  stroke={st.color}
                  strokeWidth={2.5}
                />
              );
            }
            if (st.tool === 'arrow') {
              const p0 = st.points[0];
              const p1 = st.points[st.points.length - 1];
              const x0 = p0.x * 100;
              const y0 = p0.y * 100;
              const x1 = p1.x * 100;
              const y1 = p1.y * 100;
              const angle = Math.atan2(y1 - y0, x1 - x0);
              const head = 7;
              const h1x = x1 - head * Math.cos(angle - Math.PI / 6);
              const h1y = y1 - head * Math.sin(angle - Math.PI / 6);
              const h2x = x1 - head * Math.cos(angle + Math.PI / 6);
              const h2y = y1 - head * Math.sin(angle + Math.PI / 6);
              return (
                <g key={st.id}>
                  <line
                    x1={x0}
                    y1={y0}
                    x2={x1}
                    y2={y1}
                    stroke={st.color}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                  />
                  <polygon points={`${x1},${y1} ${h1x},${h1y} ${h2x},${h2y}`} fill={st.color} />
                </g>
              );
            }
            const d = st.points
              .map(
                (p, idx) =>
                  `${idx === 0 ? 'M' : 'L'} ${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`,
              )
              .join(' ');
            return (
              <path
                key={st.id}
                d={d}
                fill="none"
                stroke={st.color}
                strokeWidth={st.tool === 'highlighter' ? 5 : 2.5}
                strokeOpacity={st.tool === 'highlighter' ? 0.45 : 0.95}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
        </svg>
      )}
    </span>
  );
}

export function RoomDrawer({
  tab,
  setTab,
  onOpenTab,
  open,
  onClose,
  roomId,
  isHost,
  canControl,
  canDraw,
  currentMemberKey,
  currentMediaId,
  currentSourceType,
  mediaAssets,
  annotations,
  messages,
  members,
  quota,
  clockMetrics,
  driftMs,
  nekoActive,
  nekoStats,
  laserMetrics,
  showReactions,
  screenShare,
  screenShareError,
  onStartScreenShare,
  onStopScreenShare,
  callJoined,
  callAudioEnabled,
  callVideoEnabled,
  callParticipants,
  onJoinCall,
  onLeaveCall,
  onToggleMic,
  onToggleCamera,
  onResetRoomBrowser,
  onToggleShowReactions,
  onSelectSource,
  onPreviewLocalUpload,
  onJumpAnnotation,
  onLocalInspectAnnotation,
  onProposeView,
  onUpdateAnnotation,
  onReplyAnnotation,
  onDeleteAnnotation,
  onDeleteMedia,
  onTogglePermission,
  onKickMember,
  onSendChat,
  onSendReaction,
}: Props) {
  const { lang, t } = useT();
  const [chatDraft, setChatDraft] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [copiedBench, setCopiedBench] = useState(false);
  const [sharePreset, setSharePreset] = useState<'motion' | 'detail'>('motion');
  const [annFilter, setAnnFilter] = useState<'all' | 'open' | AnnotationCategory>('all');
  const [annSort, setAnnSort] = useState<'pos' | 'newest'>('pos');
  const [expandedRepliesId, setExpandedRepliesId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingReplyId, setSendingReplyId] = useState<string | null>(null);
  const [sendingProposalId, setSendingProposalId] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const followChat = useRef(true);
  const [newMessages, setNewMessages] = useState(false);
  const [sendError, setSendError] = useState('');
  const lastMessage = messages.at(-1);
  const jumpToLatest = () => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
    followChat.current = true;
    setNewMessages(false);
  };

  const {
    items: uploadItems,
    pauseUpload,
    resumeUpload,
    cancelUpload,
    retryUpload,
    removeItem,
  } = useUploadStore();

  useEffect(() => {
    if (tab === 'chat') jumpToLatest();
  }, [tab, open]);

  useEffect(() => {
    if (tab !== 'chat') return;
    if (followChat.current || lastMessage?.authorKey === currentMemberKey) jumpToLatest();
    else setNewMessages(true);
  }, [lastMessage?.id, lastMessage?.authorKey, currentMemberKey, tab]);

  useEffect(() => {
    if (tab !== 'chat') return;
    const el = chatInputRef.current;
    if (!el) return;
    if (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 116)}px`;
  }, [chatDraft, tab]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement;
    panelRef.current?.querySelector<HTMLButtonElement>('.panel-bar [aria-pressed=true]')?.focus();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, [open]);

  const roomUploads = uploadItems.filter((i) => i.roomId === roomId);
  const activeUploadsCount = roomUploads.filter(
    (i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'paused',
  ).length;
  const maxImgMb = Math.round((quota?.maxImageBytes ?? 10 * 1024 * 1024) / (1024 * 1024));
  const maxMp4Mb = Math.round((quota?.maxMp4Bytes ?? 500 * 1024 * 1024) / (1024 * 1024));
  const maxDocMb = Math.round((quota?.maxDocumentBytes ?? 50 * 1024 * 1024) / (1024 * 1024));

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatDraft.trim() || sendingChat) return;
    setSendingChat(true);
    setSendError('');
    try {
      await onSendChat(chatDraft.trim());
      setChatDraft('');
    } catch (error) {
      setSendError(error instanceof Error ? error.message : t('chatSendError'));
    } finally {
      setSendingChat(false);
    }
  };

  const handleCopyBenchmark = async () => {
    const md = [
      '| Hạng mục đo | Giá trị thực tế |',
      '|---|---|',
      `| Clock Sync RTT (min / 3 samples) | ${clockMetrics.bestRttMs.toFixed(1)} ms |`,
      `| Clock Offset bù lệch | ${Math.round(clockMetrics.offsetMs)} ms |`,
      `| MP4 Sync Drift | ${driftMs} ms |`,
      `| Laser E2E Latency (avg / p95) | ${laserMetrics.avgMs} ms / ${laserMetrics.p95Ms} ms (${laserMetrics.count} mẫu) |`,
      nekoStats
        ? `| Neko WebRTC Stream | ${nekoStats.width}x${nekoStats.height} @ ${nekoStats.fps}fps · ${nekoStats.bitrateKbps} kbps · RTT ${nekoStats.rttMs} ms · Jitter ${nekoStats.jitterMs} ms · Loss ${nekoStats.packetsLost} |`
        : '| Neko WebRTC Stream | Chưa bật nguồn trình duyệt |',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(md);
      setCopiedBench(true);
      setTimeout(() => setCopiedBench(false), 1800);
    } catch {
      // ignore
    }
  };

  const renderTabs = (mobile: boolean) => (
    <div role="group" aria-label={t('drawerBtn')} className="room-tabs apple-segmented">
      {(
        [
          ['annotations', Pencil, t('notesTab'), annotations.length],
          [
            'media',
            FileImage,
            t('filesTab'),
            activeUploadsCount ? `${activeUploadsCount}↑` : mediaAssets.length,
          ],
          ['chat', MessageSquare, t('chatTab'), messages.length],
          ['members', Users, t('membersTab'), members.length],
        ] as const
      ).map(([id, Icon, label, count]) => (
        <button
          key={id}
          type="button"
          aria-pressed={!mobile && tab === id}
          onClick={() => (mobile ? onOpenTab(id) : setTab(id))}
          className="apple-segmented-btn"
        >
          <span className="inline-flex items-center gap-1">
            <Icon size={19} aria-hidden="true" />
            {!!count && <span className="tab-count">{count}</span>}
          </span>
          {label}
        </button>
      ))}
    </div>
  );

  const filteredNotes = annotations.filter((ann) => {
    if (annFilter === 'all') return true;
    if (annFilter === 'open') return !ann.resolved;
    return (ann.category ?? 'feedback') === annFilter;
  });

  return (
    <>
      <nav inert={open} className="room-navigation" aria-label={t('drawerBtn')}>
        {renderTabs(true)}
      </nav>
      {open && <div className="apple-scrim z-20 lg:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        ref={panelRef}
        aria-label={t('drawerBtn')}
        className={`${
          open ? 'flex' : 'hidden lg:flex'
        } studio-panel apple-sheet fixed inset-x-0 bottom-0 z-30 max-h-[76vh] flex-col animate-[fauve-sheet-up_0.3s_cubic-bezier(0.32,0.72,0,1)] pb-[env(safe-area-inset-bottom)] lg:static lg:max-h-none lg:w-96 lg:shrink-0 lg:animate-none lg:rounded-[22px] lg:border lg:border-[var(--separator)] lg:bg-[var(--bg-cell)] lg:pb-0 lg:shadow-none`}
      >
        <div className="apple-sheet-grabber lg:hidden" />

        {/* Segmented Tabs Header */}
        <div className="panel-bar">
          {renderTabs(false)}
          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'vi' ? 'Đóng ngăn bên' : 'Close panel'}
            className="apple-icon-btn lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {drawerError && (
          <div
            role="alert"
            className="mx-3 mt-2 flex items-center justify-between gap-2 rounded-[12px] bg-[var(--red-tint)] px-3 py-2 text-[12px] font-medium text-[var(--red-text)]"
          >
            <span>{drawerError}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setDrawerError(null)}
              className="shrink-0 opacity-75 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Tab Content (Content Layer) */}
        <div key={tab} className={`panel-content panel-${tab}`}>
          {tab === 'annotations' && (
            <div className="space-y-3">
              {annotations.length > 0 && (
                <div className="note-filters">
                  <select
                    aria-label={t('filterNotes')}
                    value={annFilter}
                    onChange={(e) => setAnnFilter(e.target.value as typeof annFilter)}
                  >
                    {(['all', 'open', 'question', 'feedback', 'issue', 'highlight'] as const).map(
                      (f) => (
                        <option key={f} value={f}>
                          {f === 'all' ? t('filterAll') : f === 'open' ? t('filterOpen') : t(`cat_${f}`)}
                        </option>
                      ),
                    )}
                  </select>
                  <select
                    aria-label={t('sortNotes')}
                    value={annSort}
                    onChange={(e) => setAnnSort(e.target.value as typeof annSort)}
                  >
                    <option value="pos">{t('sortByPos')}</option>
                    <option value="newest">{t('sortNewest')}</option>
                  </select>
                </div>
              )}
              {filteredNotes.length === 0 ? (
                <div className="panel-empty">
                  <Pencil aria-hidden="true" />
                  <h3>{annotations.length ? t('noMatchingNotes') : t('emptyNotes')}</h3>
                  {annotations.length ? (
                    <button
                      type="button"
                      className="apple-btn-tinted"
                      onClick={() => setAnnFilter('all')}
                    >
                      {t('filterAll')}
                    </button>
                  ) : canDraw ? (
                    <p>
                      {t('notesEmptyLead')} <strong>{t('annotateMode')}</strong>
                      {t('notesEmptyMid')} <strong>{t('saveNoteBtn')}</strong>.
                    </p>
                  ) : (
                    <p>{t('viewerOnlyDraw')}</p>
                  )}
                </div>
              ) : (
                [...filteredNotes]
                  .sort((a, b) => {
                    if (annSort === 'newest') {
                      return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
                    }
                    const mediaCmp = (a.mediaId ?? '').localeCompare(b.mediaId ?? '');
                    if (mediaCmp !== 0) return mediaCmp;
                    const aHasPos = a.timestampSec !== null;
                    const bHasPos = b.timestampSec !== null;
                    if (aHasPos && bHasPos) {
                      const diff = (a.timestampSec as number) - (b.timestampSec as number);
                      if (diff !== 0) return diff;
                    } else if (aHasPos !== bHasPos) {
                      return aHasPos ? -1 : 1;
                    }
                    return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
                  })
                  .map((ann) => {
                    const canLocalInspect =
                      !canControl && Boolean(currentMediaId && ann.mediaId === currentMediaId);
                    const repliesOpen = expandedRepliesId === ann.id || ann.replies.length > 0;
                    return (
                      <div
                        key={ann.id}
                        className={`note-card overflow-hidden rounded-[18px] border transition ${
                          ann.resolved
                            ? 'border-[var(--green)]/30 bg-[var(--bg-2)] opacity-80'
                            : 'border-[var(--separator)] bg-[var(--bg-2)]'
                        }`}
                      >
                        {ann.previewUrl && (
                          <button
                            type="button"
                            disabled={!canControl && !canLocalInspect}
                            onClick={() =>
                              canControl ? onJumpAnnotation(ann.id) : onLocalInspectAnnotation(ann)
                            }
                            className="relative block aspect-video w-full overflow-hidden bg-black text-left disabled:cursor-default"
                          >
                            <MiniStrokePreview annotation={ann} />
                            <span className="apple-glass-clear absolute bottom-2 left-2 flex items-center gap-1 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold">
                              <Clock className="h-3 w-3" />
                              {formatAnnotationBadge(ann, mediaAssets, t('docPageLabel'), t('imageFrameBadge'))}
                            </span>
                            <span className="apple-glass-clear absolute right-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-semibold">
                              {t(`cat_${ann.category ?? 'feedback'}`)}
                            </span>
                          </button>
                        )}

                        <div className="p-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              {!ann.previewUrl && (
                                <span className="mr-1.5 inline-block rounded-full bg-[var(--accent-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-text)]">
                                  {t(`cat_${ann.category ?? 'feedback'}`)}
                                </span>
                              )}
                              {ann.resolved && (
                                <span className="mr-1.5 inline-block rounded-full bg-[var(--green-tint)] px-2 py-0.5 text-[11px] font-semibold text-[var(--green-text)]">
                                  ✓ {t('resolvedBadge')}
                                </span>
                              )}
                              <p className="mt-1 text-[15px] font-medium text-[var(--label)]">
                                {ann.message}
                              </p>
                            </div>
                            {(isHost || ann.authorKey === currentMemberKey) && (
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void onUpdateAnnotation(ann.id, { resolved: !ann.resolved }).catch(
                                      (err: unknown) =>
                                        setDrawerError(
                                          err instanceof Error ? err.message : 'Không thể cập nhật ghi chú.'
                                        )
                                    )
                                  }
                                  aria-label={ann.resolved ? t('reopenNoteBtn') : t('resolveNoteBtn')}
                                  title={ann.resolved ? t('reopenNoteBtn') : t('resolveNoteBtn')}
                                  className={`apple-hit-target flex h-8 w-8 items-center justify-center rounded-full ${
                                    ann.resolved
                                      ? 'bg-[var(--green-tint)] text-[var(--green-text)]'
                                      : 'text-[var(--label-2)] hover:bg-[var(--green-tint)] hover:text-[var(--green-text)]'
                                  }`}
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void onDeleteAnnotation(ann.id).catch((err: unknown) =>
                                      setDrawerError(
                                        err instanceof Error ? err.message : 'Không thể xóa ghi chú.'
                                      )
                                    )
                                  }
                                  aria-label={t('deleteNote')}
                                  title={t('deleteNote')}
                                  className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full text-[var(--label-2)] hover:bg-[var(--red-tint)] hover:text-[var(--red-text)]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[var(--label-2)]">
                            <div className="flex items-center gap-2">
                              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--label)]">
                                <span
                                  className="ink-dot"
                                  style={inkStyle(ann.authorKey)}
                                  aria-hidden="true"
                                />
                                {ann.authorName}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRepliesId((prev) => (prev === ann.id ? null : ann.id))
                                }
                                aria-label="Mở phản hồi"
                                className="flex items-center gap-1 rounded-full bg-[var(--fill-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--label)] hover:bg-[var(--fill)]"
                              >
                                <MessageSquare className="h-3 w-3" />
                                <span>{ann.replies.length}</span>
                              </button>
                            </div>

                            {canControl ? (
                              <button
                                type="button"
                                onClick={() => onJumpAnnotation(ann.id)}
                                className="apple-btn-tinted min-h-[28px] bg-[var(--accent-tint)] px-2.5 py-1 text-[11px] text-[var(--accent-text)]"
                              >
                                <Play className="h-3 w-3 fill-current" />
                                {t('openExactMoment')}
                              </button>
                            ) : (
                              <div className="flex items-center gap-1">
                                {canLocalInspect && (
                                  <button
                                    type="button"
                                    onClick={() => onLocalInspectAnnotation(ann)}
                                    className="apple-btn-tinted min-h-[28px] bg-[var(--amber-tint)] px-2.5 py-1 text-[11px] text-[var(--amber-text)]"
                                  >
                                    <Play className="h-3 w-3 fill-current" />
                                    {t('inspectLocalBtn')}
                                  </button>
                                )}
                                {ann.mediaId && (
                                  <button
                                    type="button"
                                    disabled={sendingProposalId === ann.id}
                                    onClick={async () => {
                                      if (sendingProposalId === ann.id) return;
                                      setSendingProposalId(ann.id);
                                      setDrawerError(null);
                                      const asset = mediaAssets.find((m) => m.id === ann.mediaId);
                                      try {
                                        await onProposeView({
                                          sourceType: asset?.kind ?? 'image',
                                          mediaId: ann.mediaId,
                                          positionSec: ann.timestampSec,
                                          annotationId: ann.id,
                                          note: ann.message,
                                        });
                                      } catch (err: unknown) {
                                        setDrawerError(
                                          err instanceof Error ? err.message : 'Không thể gửi lời mời xem.'
                                        );
                                      } finally {
                                        setSendingProposalId((cur) => (cur === ann.id ? null : cur));
                                      }
                                    }}
                                    className="apple-btn-tinted min-h-[28px] bg-[var(--blue-tint)] px-2.5 py-1 text-[11px] text-[var(--blue-text)] disabled:opacity-50"
                                  >
                                    <Share2 className="h-3 w-3" />
                                    {t('proposeShortBtn')}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {repliesOpen && (
                            <div className="mt-2.5 space-y-1.5 border-t border-[var(--separator)] pt-2">
                              {ann.replies.map((rep) => (
                                <div
                                  key={rep.id}
                                  className="rounded-[10px] bg-[var(--bg-cell)] px-2.5 py-1.5 text-[11px]"
                                >
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--label)]">
                                    <span
                                      className="ink-dot"
                                      style={inkStyle(rep.authorKey)}
                                      aria-hidden="true"
                                    />
                                    {rep.authorName}:
                                  </span>{' '}
                                  <span className="text-[var(--label)]">{rep.message}</span>
                                </div>
                              ))}
                              <form
                                onSubmit={async (e) => {
                                  e.preventDefault();
                                  const draft = (replyDrafts[ann.id] ?? '').trim();
                                  if (!draft || sendingReplyId === ann.id) return;
                                  setSendingReplyId(ann.id);
                                  setDrawerError(null);
                                  try {
                                    await onReplyAnnotation(ann.id, draft);
                                    setReplyDrafts((prev) => ({ ...prev, [ann.id]: '' }));
                                  } catch (err: unknown) {
                                    setDrawerError(
                                      err instanceof Error ? err.message : 'Không thể gửi phản hồi.'
                                    );
                                  } finally {
                                    setSendingReplyId((cur) => (cur === ann.id ? null : cur));
                                  }
                                }}
                                className="flex items-center gap-1.5"
                              >
                                <input
                                  type="text"
                                  value={replyDrafts[ann.id] ?? ''}
                                  onChange={(e) =>
                                    setReplyDrafts((prev) => ({
                                      ...prev,
                                      [ann.id]: e.target.value,
                                    }))
                                  }
                                  placeholder={t('replyPlaceholder')}
                                  className="apple-field min-h-[32px] px-2.5 py-1 text-[16px] lg:text-[12px]"
                                />
                                <button
                                  type="submit"
                                  aria-label="Gửi trả lời"
                                  disabled={!(replyDrafts[ann.id] ?? '').trim() || sendingReplyId === ann.id}
                                  className="apple-btn-prominent apple-hit-target h-8 min-h-[32px] w-8 shrink-0 p-0"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                </button>
                              </form>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          )}

          {tab === 'media' && (
            <div className="space-y-4">
              {/* Ready Room Media Assets */}
              <div className="space-y-2">
                <h4 className="px-1 text-[17px] font-semibold">
                  {t('roomLibraryTitle')} ({mediaAssets.length})
                </h4>
                {mediaAssets.length === 0 ? (
                  <p className="rounded-[14px] bg-[var(--fill-2)] p-5 text-center text-[13px] text-[var(--label-2)]">
                    {t('roomLibraryEmpty')}
                  </p>
                ) : (
                  <div className="apple-list bg-[var(--bg-2)]">
                    {mediaAssets.map((asset) => {
                      const isActive = currentMediaId === asset.id;
                      return (
                        <div
                          key={asset.id}
                          className={`apple-list-row ${isActive ? 'bg-[var(--accent-tint)]' : ''}`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            {asset.kind === 'image' ? (
                              <FileImage className="h-4 w-4 shrink-0 text-[var(--blue-text)]" />
                            ) : asset.kind === 'document' ? (
                              <FileText className="h-4 w-4 shrink-0 text-[var(--amber-text)]" />
                            ) : (
                              <FileVideo className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                            )}
                            <div className="min-w-0">
                              <p className="truncate text-[13px] font-semibold text-[var(--label)]">
                                {asset.originalName}
                              </p>
                              <p className="font-mono text-[11px] text-[var(--label-2)]">
                                {asset.kind === 'document'
                                  ? `DOC · ${asset.pageCount ?? 1} ${t('docPagesUnit')}`
                                  : asset.kind.toUpperCase()}{' '}
                                · {formatBytes(asset.sizeBytes)}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {canControl && (
                              <button
                                type="button"
                                onClick={() => onSelectSource(asset.kind, asset.id)}
                                className={
                                  isActive
                                    ? 'apple-btn-prominent min-h-[44px] px-3 py-1 text-[13px]'
                                    : 'apple-btn-tinted min-h-[44px] px-3 py-1 text-[13px]'
                                }
                              >
                                {isActive ? t('presentingNow') : t('presentBtn')}
                              </button>
                            )}
                            {isHost && (
                              <button
                                type="button"
                                onClick={() =>
                                  void onDeleteMedia(asset.id).catch((err: unknown) =>
                                    setDrawerError(
                                      err instanceof Error ? err.message : 'Không thể xóa tệp.'
                                    )
                                  )
                                }
                                aria-label={t('deleteFileTitle')}
                                title={t('deleteFileTitle')}
                                className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full text-[var(--label-2)] hover:bg-[var(--red-tint)] hover:text-[var(--red-text)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Upload Queue */}
              {roomUploads.length > 0 && (
                <div className="space-y-2">
                  <h4 className="px-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--label-2)]">
                    {t('uploadQueueTitle')}
                  </h4>
                  {roomUploads.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-[14px] border border-[var(--separator)] bg-[var(--bg-2)] p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-[var(--label)]">{item.name}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.resumable && (
                            <span className="rounded-full bg-[var(--blue-tint)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--blue-text)]">
                              tus
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-[var(--label-2)]">
                            {formatBytes(item.sizeBytes)}
                          </span>
                        </div>
                      </div>

                      {(item.status === 'uploading' ||
                        item.status === 'queued' ||
                        item.status === 'paused') && (
                        <div className="mt-2">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--fill-2)]">
                            <div
                              className={`h-full rounded-full transition-all ${
                                item.status === 'paused'
                                  ? 'bg-[var(--amber)]'
                                  : 'bg-[var(--accent-fill)]'
                              }`}
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-[var(--label-2)]">
                              {item.status === 'queued'
                                ? t('queueWaiting')
                                : item.status === 'paused'
                                  ? `${lang === 'vi' ? 'Tạm dừng ở' : 'Paused at'} ${item.progress}%`
                                  : `${lang === 'vi' ? 'Đang tải' : 'Uploading'} ${item.progress}%`}
                            </span>
                            <div className="flex items-center gap-2.5 font-medium">
                              {isHost && item.kind !== 'document' && (
                                <button
                                  type="button"
                                  onClick={() => onPreviewLocalUpload(item)}
                                  className="text-[var(--blue-text)] hover:underline"
                                >
                                  {t('previewLocalBtn')}
                                </button>
                              )}
                              {item.resumable && item.status === 'uploading' && (
                                <button
                                  type="button"
                                  onClick={() => pauseUpload(item.id)}
                                  className="flex items-center gap-0.5 text-[var(--amber-text)] hover:underline"
                                >
                                  <Pause className="h-3 w-3" /> {t('pauseBtn')}
                                </button>
                              )}
                              {item.resumable && item.status === 'paused' && (
                                <button
                                  type="button"
                                  onClick={() => resumeUpload(item.id)}
                                  className="flex items-center gap-0.5 text-[var(--green-text)] hover:underline"
                                >
                                  <Play className="h-3 w-3" /> {t('resumeBtn')}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => cancelUpload(item.id)}
                                className="text-[var(--red-text)] hover:underline"
                              >
                                {t('cancelBtn')}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {item.status === 'ready' && (
                        <div className="mt-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--green-text)]">
                          <span className="flex items-center gap-1">
                            <CheckCircle2 className="h-3.5 w-3.5" /> {t('readyLabel')}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            className="text-[var(--label-2)] hover:text-[var(--label)]"
                          >
                            {t('hideBtn')}
                          </button>
                        </div>
                      )}

                      {(item.status === 'error' || item.status === 'cancelled') && (
                        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-medium text-[var(--red-text)]">{item.error}</span>
                          <div className="flex shrink-0 items-center gap-2 font-medium">
                            <button
                              type="button"
                              onClick={() => retryUpload(item.id)}
                              className="flex items-center gap-1 text-[var(--accent-text)] hover:underline"
                            >
                              <RotateCcw className="h-3 w-3" />{' '}
                              {item.resumable && item.uploadedOffset > 0
                                ? `${t('resumeBtn')} (${item.progress}%)`
                                : t('retryBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeItem(item.id)}
                              className="text-[var(--label-2)] hover:text-[var(--label)]"
                            >
                              {t('removeBtn')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {isHost && (
                <div className="rounded-[18px] border border-dashed border-[var(--separator)] bg-[var(--bg-2)] p-3.5">
                  <label className="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg text-center focus-within:outline">
                    <Upload className="h-5 w-5 text-[var(--accent-text)]" />
                    <span className="text-[12px] font-semibold text-[var(--label)]">
                      {lang === 'vi'
                        ? `Ảnh (≤${maxImgMb} MB) · Tài liệu Office/PDF (≤${maxDocMb} MB) · MP4 (≤${maxMp4Mb} MB)`
                        : `Images (≤${maxImgMb} MB) · Office/PDF (≤${maxDocMb} MB) · MP4 (≤${maxMp4Mb} MB)`}
                    </span>
                    <span className="text-[11px] text-[var(--label-2)]">{t('uploadPickSub')}</span>
                    <RoomFileInput roomId={roomId} />
                  </label>

                  {quota && (
                    <div className="mt-3 border-t border-[var(--separator)] pt-2.5 text-[11px] text-[var(--label-2)]">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1">
                          <HardDrive className="h-3 w-3" /> {t('storageUsedLabel')}
                        </span>
                        <span className="font-mono font-semibold text-[var(--label)]">
                          {formatBytes(quota.usedBytes + quota.inFlightBytes)} /{' '}
                          {formatBytes(quota.quotaBytes)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--fill-2)]">
                        <div
                          className="h-full rounded-full bg-[var(--accent-fill)] transition-all"
                          style={{
                            width: `${Math.min(
                              100,
                              ((quota.usedBytes + quota.inFlightBytes) / quota.quotaBytes) * 100,
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {canControl && (
                <div className="space-y-2.5">
                  <div className="apple-list bg-[var(--bg-2)]">
                    <button
                      type="button"
                      onClick={() => onSelectSource('browser')}
                      className={`apple-list-row w-full text-left text-[13px] font-semibold transition ${
                        currentSourceType === 'browser'
                          ? 'bg-[var(--accent-tint)]'
                          : 'hover:bg-[var(--fill-2)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 text-[var(--label)]">
                        <Globe className="h-4 w-4 text-[var(--green-text)]" />
                        {t('roomBrowserBtn')}
                      </span>
                      <span className="text-[11px] font-semibold text-[var(--accent-text)]">
                        {currentSourceType === 'browser' ? t('presentingNow') : t('openOrPresent')}
                      </span>
                    </button>
                    {isHost && !nekoActive && (
                      <button
                        type="button"
                        onClick={() =>
                          void onResetRoomBrowser().catch((err: unknown) =>
                            setDrawerError(
                              err instanceof Error ? err.message : 'Không thể đặt lại trình duyệt phòng.'
                            )
                          )
                        }
                        className="apple-list-row w-full justify-center text-[12px] font-semibold text-[var(--red-text)] hover:bg-[var(--red-tint)]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        {t('resetRoomBrowserBtn')}
                      </button>
                    )}
                  </div>

                  {/* Low-Latency P2P Screen Share Card */}
                  <div className="rounded-[18px] border border-[var(--separator)] bg-[var(--bg-2)] p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--label)]">
                        <MonitorUp className="h-4 w-4 text-[var(--blue-text)]" />
                        {t('screenShareTitle')}
                      </span>
                    </div>

                    {!screenShare.active || screenShare.sharerKey === currentMemberKey ? (
                      <div className="mt-2.5 space-y-2.5">
                        {!screenShare.active && (
                          <div className="apple-segmented grid w-full grid-cols-2">
                            <button
                              type="button"
                              aria-pressed={sharePreset === 'motion'}
                              onClick={() => setSharePreset('motion')}
                              className="apple-segmented-btn py-1.5 text-[11px]"
                            >
                              {t('screenShareMotion')}
                            </button>
                            <button
                              type="button"
                              aria-pressed={sharePreset === 'detail'}
                              onClick={() => setSharePreset('detail')}
                              className="apple-segmented-btn py-1.5 text-[11px]"
                            >
                              {t('screenShareDetail')}
                            </button>
                          </div>
                        )}

                        {screenShare.active && screenShare.sharerKey === currentMemberKey ? (
                          <button
                            type="button"
                            onClick={onStopScreenShare}
                            className="apple-btn-tinted w-full bg-[var(--red-tint)] py-2 text-xs text-[var(--red-text)]"
                          >
                            <MonitorUp className="h-3.5 w-3.5" /> {t('screenShareStopBtn')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void onStartScreenShare(sharePreset)}
                            className="apple-btn-tinted w-full bg-[var(--blue-tint)] py-2 text-xs text-[var(--blue-text)]"
                          >
                            <MonitorUp className="h-3.5 w-3.5" /> {t('screenShareStartBtn')}
                          </button>
                        )}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-[12px] text-[var(--label-2)]">
                        {screenShare.sharerName}: {t('screenSharingBy')}
                      </p>
                    )}

                    {screenShareError && (
                      <p className="mt-1.5 text-[12px] font-medium text-[var(--red-text)]">
                        {screenShareError}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'chat' && (
            <div className="chat-layout">
              <div
                className="chat-log"
                ref={logRef}
                role="log"
                aria-label={t('roomChat')}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  followChat.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                  if (followChat.current) setNewMessages(false);
                }}
              >
                {!messages.length && (
                  <div className="panel-empty">
                    <MessageSquare aria-hidden="true" />
                    <h3>{t('roomChat')}</h3>
                    <p>{t('chatEmpty')}</p>
                  </div>
                )}
                {messages.map((msg, i) => {
                  const mine = msg.authorKey === currentMemberKey;
                  const previous = messages[i - 1];
                  const grouped =
                    previous &&
                    previous.authorKey === msg.authorKey &&
                    msg.createdAt - previous.createdAt < 120000;
                  const time = new Date(msg.createdAt);
                  return (
                    <article key={msg.id} className={mine ? 'chat-message mine' : 'chat-message'}>
                      {!grouped && (
                        <div className="chat-author">
                          {!mine && (
                            <span
                              className="apple-avatar"
                              style={inkStyle(msg.authorKey)}
                              aria-hidden="true"
                            >
                              {initialsOf(msg.authorName)}
                            </span>
                          )}
                          <strong className="truncate">{msg.authorName}</strong>
                          <time dateTime={time.toISOString()}>
                            {time.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })}
                          </time>
                        </div>
                      )}
                      <p title={time.toLocaleString(lang)}>{msg.content}</p>
                    </article>
                  );
                })}
              </div>
              {newMessages && (
                <button type="button" onClick={jumpToLatest} className="apple-btn-tinted mx-auto">
                  <ArrowDown size={16} />
                  {t('newMessages')}
                </button>
              )}
              <div className="chat-reactions">
                {REACTION_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`${lang === 'vi' ? 'Thả biểu cảm' : 'React'} ${emoji}`}
                    onClick={() => onSendReaction(emoji)}
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={showReactions}
                  onClick={onToggleShowReactions}
                  aria-label={t('toggleReactionsTitle')}
                  title={t('toggleReactionsTitle')}
                >
                  {showReactions ? <Eye size={18} /> : <EyeOff size={18} />}
                </button>
              </div>
              {sendError && (
                <p role="alert" className="text-sm text-[var(--red-text)]">
                  {sendError}
                </p>
              )}
              <form onSubmit={handleChatSubmit} className="chat-composer">
                <textarea
                  ref={chatInputRef}
                  rows={1}
                  aria-label={t('messagesLabel')}
                  value={chatDraft}
                  readOnly={sendingChat}
                  onChange={(e) => setChatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={t('chatPlaceholder')}
                  maxLength={500}
                />
                <button
                  type="submit"
                  aria-label={t('sendMessage')}
                  disabled={sendingChat || !chatDraft.trim()}
                >
                  <ArrowUp size={21} strokeWidth={2.7} />
                </button>
              </form>
            </div>
          )}

          {tab === 'members' && (
            <div className="space-y-4">
              {/* Grouped Member List with Native Apple Switches */}
              <div className="apple-list bg-[var(--bg-2)]">
                {members.map((m) => (
                  <div key={m.memberKey} className="apple-list-row flex-wrap">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="apple-avatar" style={inkStyle(m.memberKey)} aria-hidden="true">
                        {initialsOf(m.displayName)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-[var(--label)]">
                            {m.displayName}
                          </span>
                          {m.role === 'host' && (
                            <span className="rounded-full bg-[var(--accent-tint)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent-text)]">
                              {lang === 'vi' ? 'Chủ phòng' : 'Host'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--label-2)]">
                          <span className="inline-flex items-center gap-1">
                            <span
                              className={`status-dot ${
                                m.online ? 'bg-[var(--green)]' : 'bg-[var(--label-3)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span>
                              {m.online
                                ? lang === 'vi'
                                  ? 'Trực tuyến'
                                  : 'Online'
                                : lang === 'vi'
                                  ? 'Ngoại tuyến'
                                  : 'Offline'}
                            </span>
                          </span>
                          <span>·</span>
                          <span>
                            {m.canControl
                              ? t('roleControlDraw')
                              : m.canDraw
                                ? t('roleDrawOnly')
                                : t('roleViewOnly')}
                          </span>
                        </div>
                      </div>
                    </div>

                    {isHost && m.role !== 'host' ? (
                      <div className="permissions">
                        <label className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--label-2)]">
                          <Pencil className="h-3 w-3" />
                          <span>{t('drawShort')}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={m.canDraw}
                            aria-label={`${t('drawShort')} ${m.displayName}`}
                            onClick={() => onTogglePermission(m.memberKey, { canDraw: !m.canDraw })}
                            className="apple-switch"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--label-2)]">
                          <MousePointerClick className="h-3 w-3" />
                          <span>{t('controlShort')}</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={m.canControl}
                            aria-label={`${t('controlShort')} ${m.displayName}`}
                            onClick={() =>
                              onTogglePermission(m.memberKey, { canControl: !m.canControl })
                            }
                            className="apple-switch"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            void onKickMember(m.memberKey).catch((err: unknown) =>
                              setDrawerError(
                                err instanceof Error ? err.message : 'Không thể mời thành viên ra.'
                              )
                            )
                          }
                          aria-label={t('kickMemberTitle')}
                          title={t('kickMemberTitle')}
                          className="apple-hit-target flex h-8 w-8 items-center justify-center rounded-full bg-[var(--fill-2)] text-[var(--label-2)] hover:bg-[var(--red-tint)] hover:text-[var(--red-text)]"
                        >
                          <UserX className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <Users className="h-4 w-4 text-[var(--label-3)]" />
                    )}
                  </div>
                ))}
              </div>

              {/* Voice & Video Call Card */}
              <div className="rounded-[18px] border border-[var(--separator)] bg-[var(--bg-2)] p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--label)]">
                    {t('callCardTitle')} ({callParticipants.length})
                  </span>
                  {callJoined && (
                    <span className="rounded-full bg-[var(--green-tint)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--green-text)]">
                      {t('callConnectedBadge')}
                    </span>
                  )}
                </div>

                {!callJoined ? (
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void onJoinCall(false)}
                      className="apple-btn-tinted bg-[var(--green-tint)] py-2 text-xs text-[var(--green-text)]"
                    >
                      <Phone className="h-3.5 w-3.5" /> {t('voiceCallBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onJoinCall(true)}
                      className="apple-btn-tinted bg-[var(--blue-tint)] py-2 text-xs text-[var(--blue-text)]"
                    >
                      <Video className="h-3.5 w-3.5" /> {t('videoCallBtn')}
                    </button>
                  </div>
                ) : (
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={callAudioEnabled}
                      onClick={onToggleMic}
                      className={`apple-btn-tinted flex-1 py-1.5 text-xs ${
                        callAudioEnabled ? '' : 'bg-[var(--red-tint)] text-[var(--red-text)]'
                      }`}
                    >
                      {callAudioEnabled ? (
                        <Mic className="h-3.5 w-3.5" />
                      ) : (
                        <MicOff className="h-3.5 w-3.5" />
                      )}
                      {callAudioEnabled ? t('muteMicBtn') : t('unmuteMicBtn')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={callVideoEnabled}
                      onClick={() => void onToggleCamera()}
                      className={`apple-btn-tinted flex-1 py-1.5 text-xs ${
                        callVideoEnabled ? 'bg-[var(--accent-fill)] text-white' : ''
                      }`}
                    >
                      {callVideoEnabled ? (
                        <Video className="h-3.5 w-3.5" />
                      ) : (
                        <VideoOff className="h-3.5 w-3.5" />
                      )}
                      {callVideoEnabled ? t('camOffBtn') : t('camOnBtn')}
                    </button>
                    <button
                      type="button"
                      onClick={onLeaveCall}
                      aria-label={t('leaveCallTitle')}
                      title={t('leaveCallTitle')}
                      className="apple-hit-target flex h-9 w-9 items-center justify-center rounded-full bg-[var(--red-fill)] text-white hover:brightness-110"
                    >
                      <PhoneOff className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <details className="quality-details">
                <summary>
                  <Activity size={17} />
                  {t('benchmarkTitle')}
                </summary>
                <div>
                  <button
                    type="button"
                    onClick={() => void handleCopyBenchmark()}
                    className="apple-btn-tinted min-h-[28px] px-2.5 py-1 text-[11px]"
                  >
                    {copiedBench ? (
                      <Check className="h-3 w-3 text-[var(--green-text)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedBench ? t('copiedBenchmark') : t('copyBenchmark')}
                  </button>
                </div>

                <div className="mt-2.5 grid grid-cols-2 gap-1.5 font-mono text-[11px] text-[var(--label-2)]">
                  <div className="rounded-[10px] bg-[var(--bg-cell)] px-2.5 py-1.5">
                    RTT:{' '}
                    <strong className="text-[var(--green-text)]">
                      {clockMetrics.bestRttMs.toFixed(1)} ms
                    </strong>
                  </div>
                  <div className="rounded-[10px] bg-[var(--bg-cell)] px-2.5 py-1.5">
                    Clock Offset:{' '}
                    <strong className="text-[var(--label)]">
                      {Math.round(clockMetrics.offsetMs)} ms
                    </strong>
                  </div>
                  <div className="rounded-[10px] bg-[var(--bg-cell)] px-2.5 py-1.5">
                    MP4 Drift: <strong className="text-[var(--label)]">{driftMs} ms</strong>
                  </div>
                  <div className="rounded-[10px] bg-[var(--bg-cell)] px-2.5 py-1.5">
                    Laser E2E:{' '}
                    <strong className="text-[var(--label)]">
                      {laserMetrics.count > 0
                        ? `${laserMetrics.avgMs} / p95 ${laserMetrics.p95Ms}ms`
                        : '—'}
                    </strong>
                  </div>
                </div>

                {nekoStats && (
                  <div className="mt-2 rounded-[10px] bg-[var(--green-tint)] px-2.5 py-1.5 font-mono text-[11px] font-medium text-[var(--green-text)]">
                    Neko WebRTC: {nekoStats.width}×{nekoStats.height} @ {nekoStats.fps}fps ·{' '}
                    {nekoStats.bitrateKbps} kbps · RTT {nekoStats.rttMs}ms · Jitter {nekoStats.jitterMs}
                    ms · Loss {nekoStats.packetsLost}
                  </div>
                )}
              </details>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
