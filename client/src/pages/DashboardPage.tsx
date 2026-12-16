import { ThemeToggle } from '../components/ThemeToggle.js';
import { useEffect, useId, useState } from 'react';
import {
  ChevronRight,
  Download,
  Clapperboard,
  Ticket,
  FolderLock,
  Languages,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
  WifiOff,
} from 'lucide-react';
import type { BrowserProfileInfo, RoomSummary } from '@fauve/shared';
import { ApiError, api } from '../lib/api.js';
import { useAuthStore } from '../stores/authStore.js';
import { FauveBrand } from '../components/FauveBrand.js';
import { usePWA } from '../hooks/usePWA.js';
import { useI18nStore, useT } from '../i18n/translations.js';
import { AccountSettingsModal } from '../components/AccountSettingsModal.js';
import { PullDownMenu } from '../components/PullDownMenu.js';
import { confirmDialog, promptDialog } from '../stores/dialogStore.js';
import { inkStyle, initialsOf } from '../lib/ink.js';
import {
  cacheRoomForOffline,
  getCachedAnnotations,
  getCachedRooms,
  pruneCachedRooms,
  removeRoomFromOfflineCache,
  type CachedAnnotationRecord,
} from '../lib/offlineCache.js';
import { OfflineReviewModal } from '../components/OfflineReviewModal.js';

interface Props {
  onOpenRoom: (code: string) => void;
}

export function DashboardPage({ onOpenRoom }: Props) {
  const { session, logout } = useAuthStore();
  const { isOnline, canInstall, promptInstall } = usePWA();
  const { t } = useT();
  const toggleLang = useI18nStore((s) => s.toggleLang);
  const uid = useId();

  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [profile, setProfile] = useState<BrowserProfileInfo | null>(null);
  const [newRoomName, setNewRoomName] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [resettingProfile, setResettingProfile] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const [offlineRoom, setOfflineRoom] = useState<{
    room: RoomSummary;
    annotations: CachedAnnotationRecord[];
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ownerKey = session?.memberKey;
    const load = async () => {
      if (!ownerKey) {
        setRooms([]);
        return;
      }
      if (isOnline) {
        try {
          const { rooms: list } = await api.getRooms();
          if (cancelled) return;
          setRooms(list);
          for (const r of list) {
            void cacheRoomForOffline(ownerKey, r);
          }
          void pruneCachedRooms(
            ownerKey,
            list.map((r) => r.id)
          );
          if (session?.role === 'host') {
            try {
              const p = await api.getProfile();
              if (!cancelled) setProfile(p.profile);
            } catch {
              // keep room list even if profile fetch fails transiently
            }
          }
          return;
        } catch (err: unknown) {
          if (cancelled) return;
          if (err instanceof ApiError && err.status === 401) {
            void logout();
            return;
          }
          // Fall back to cached rooms
        }
      }

      const cached = await getCachedRooms(ownerKey);
      if (!cancelled) {
        setRooms(cached.map((c) => c.room));
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [isOnline, session?.role, session?.memberKey, logout]);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const { room } = await api.createRoom(newRoomName);
      if (session?.memberKey) {
        void cacheRoomForOffline(session.memberKey, room);
      }
      onOpenRoom(room.code);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể tạo phòng.');
    } finally {
      setCreating(false);
    }
  };

  const handleOpenRoom = async (room: RoomSummary) => {
    if (isOnline) {
      onOpenRoom(room.code);
      return;
    }
    const annotations = session?.memberKey
      ? await getCachedAnnotations(session.memberKey, room.id)
      : [];
    setOfflineRoom({ room, annotations });
  };

  const handleResetProfile = async () => {
    const ok = await confirmDialog({
      title: t('resetProfileTitle'),
      message: t('profileResetConfirm'),
      confirmLabel: t('resetProfileBtn'),
      destructive: true,
    });
    if (!ok) return;
    setResettingProfile(true);
    setError(null);
    try {
      const res = await api.resetProfile();
      setProfile((prev) => (prev ? { ...prev, profileBytes: res.profileBytes } : prev));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể đặt lại hồ sơ.');
    } finally {
      setResettingProfile(false);
    }
  };

  const handleRenameRoom = async (room: RoomSummary) => {
    const nextName = await promptDialog({
      title: t('renameRoomTitle'),
      inputLabel: t('roomNameLabel'),
      defaultValue: room.name,
      confirmLabel: t('saveBtn'),
      maxLength: 60,
    });
    if (!nextName || nextName === room.name) return;
    setError(null);
    try {
      const res = await api.renameRoom(room.id, nextName);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? res.room : r)));
      if (session?.memberKey) void cacheRoomForOffline(session.memberKey, res.room);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể đổi tên phòng.');
    }
  };

  const handleRegenerateCode = async (room: RoomSummary) => {
    setError(null);
    try {
      const res = await api.regenerateRoomCode(room.id);
      setRooms((prev) => prev.map((r) => (r.id === room.id ? res.room : r)));
      if (session?.memberKey) void cacheRoomForOffline(session.memberKey, res.room);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể đổi mã mời.');
    }
  };

  const handleDeleteRoom = async (room: RoomSummary) => {
    const ok = await confirmDialog({
      title: t('deleteRoomTitleConfirm'),
      message: t('deleteRoomConfirm'),
      confirmLabel: t('deleteRoomBtn'),
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    try {
      await api.deleteRoom(room.id);
      setRooms((prev) => prev.filter((r) => r.id !== room.id));
      if (session?.memberKey) {
        void removeRoomFromOfflineCache(session.memberKey, room.id);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể xóa phòng.');
    }
  };

  return (
    <div className="library min-h-dvh bg-[var(--bg-grouped)] pb-12">
      {/* Layer 2: Floating Sticky Liquid Glass Toolbar (single row on all widths) */}
      <div
        className="sticky top-0 z-30 px-4 pt-3 sm:px-6"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <header className="apple-glass mx-auto flex w-full items-center justify-between gap-3 rounded-[20px] px-3.5 py-2">
          <FauveBrand />
          <div className="flex shrink-0 items-center gap-2">
            <ThemeToggle />
            {!isOnline && (
              <span
                role="status"
                className="flex items-center gap-1.5 rounded-full bg-[var(--amber-tint)] px-3 py-1.5 text-[12px] font-semibold text-[var(--amber-text)]"
              >
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{t('offlineBadge')}</span>
              </span>
            )}

            {canInstall && (
              <button
                type="button"
                onClick={() => void promptInstall()}
                aria-label={t('installApp')}
                className="apple-btn-tinted apple-hit-target hidden px-3 text-[13px] text-[var(--accent-text)] sm:inline-flex"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{t('installApp')}</span>
              </button>
            )}

            {session?.role === 'host' && isOnline && (
              <button
                type="button"
                onClick={() => setAccountOpen(true)}
                aria-label={t('accountBtn')}
                className="apple-btn-tinted apple-hit-target hidden px-3 text-[13px] sm:inline-flex"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
                <span>{t('accountBtn')}</span>
              </button>
            )}

            <PullDownMenu
              label={t('moreActions')}
              icon={<span className="apple-avatar" style={inkStyle(session?.memberKey)} aria-hidden="true">
                {initialsOf(session?.displayName)}
              </span>}
              header={
                <div className="flex items-center gap-2.5">
                  <span
                    className="apple-avatar"
                    style={inkStyle(session?.memberKey)}
                    aria-hidden="true"
                  >
                    {initialsOf(session?.displayName)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold text-[var(--label)]">
                      {session?.displayName}
                    </p>
                    <p className="text-[12px] text-[var(--label-2)]">{t('yourInk')}</p>
                  </div>
                </div>
              }
              items={[
                {
                  key: 'account',
                  label: t('accountBtn'),
                  icon: <Settings className="h-4 w-4" aria-hidden="true" />,
                  onSelect: () => setAccountOpen(true),
                  hidden: !(session?.role === 'host' && isOnline),
                },
                {
                  key: 'install',
                  label: t('installApp'),
                  icon: <Download className="h-4 w-4" aria-hidden="true" />,
                  onSelect: () => void promptInstall(),
                  hidden: !canInstall,
                },
                {
                  key: 'lang',
                  label: t('languageMenu'),
                  icon: <Languages className="h-4 w-4" aria-hidden="true" />,
                  onSelect: toggleLang,
                },
                {
                  key: 'logout',
                  label: t('logout'),
                  icon: <LogOut className="h-4 w-4" aria-hidden="true" />,
                  onSelect: () => void logout(),
                  destructive: true,
                  separatorBefore: true,
                },
              ]}
            />
          </div>
        </header>
      </div>

      {/* Layer 1: Opaque Content Layer */}
      <main className="mx-auto w-full space-y-7 px-4 pt-6 sm:px-6">
        {/* Room library greeting */}
        <div className="library-welcome">
          <div className="min-w-0">
            <h1
              className="truncate text-[28px] font-bold leading-[34px] tracking-tight sm:text-[34px] sm:leading-[41px]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {t('hello')}, {session?.displayName}
            </h1>
            <p className="mt-1 text-[15px] text-white">{t('brandTagline')}</p>
          </div>
        </div>

        {/* Actions Grid — max 1 prominent button per view (buttons.md) */}
        <div className="library-actions">
          <div className={session?.role === 'host' ? 'grid gap-4 md:grid-cols-2' : ''}>
            {session?.role === 'host' && (
              <form onSubmit={handleCreateRoom} className="apple-card p-5">
                <h2 className="flex items-center gap-2 text-[19px] font-semibold tracking-tight">
                  <Clapperboard size={21} aria-hidden="true" className="text-[var(--accent-text)]" />
                  {t('createRoomTitle')}
                </h2>
                <p className="mt-2 text-[14px] leading-[20px] text-[var(--label-2)]">
                  {t('createRoomDesc')}
                </p>
                <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                  <label htmlFor={`${uid}-new-room`} className="sr-only">
                    {t('roomNameLabel')}
                  </label>
                  <input
                    id={`${uid}-new-room`}
                    type="text"
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                    placeholder={t('createRoomPlaceholder')}
                    disabled={!isOnline}
                    className="apple-field min-w-0 flex-1"
                  />
                  <button
                    type="submit"
                    disabled={creating || !isOnline}
                    className="apple-btn-prominent min-h-[44px] shrink-0 px-4 text-[15px]"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{t('createRoomBtn')}</span>
                  </button>
                </div>
              </form>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (joinCode.trim()) onOpenRoom(joinCode.trim().toUpperCase());
              }}
              className="apple-card p-5"
            >
              <h2 className="flex items-center gap-2 text-[19px] font-semibold tracking-tight">
                <Ticket size={21} aria-hidden="true" className="text-[var(--accent-text)]" />
                {t('joinRoomTitle')}
              </h2>
              <p className="mt-2 text-[14px] leading-[20px] text-[var(--label-2)]">
                {t('joinRoomDesc')}
              </p>
              <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                <label htmlFor={`${uid}-join-code`} className="sr-only">
                  {t('roomCodeLabel')}
                </label>
                <input
                  id={`${uid}-join-code`}
                  type="text"
                  required
                  minLength={6}
                  maxLength={6}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.trim().toUpperCase())}
                  placeholder="A7K9P2"
                  disabled={!isOnline}
                  className="apple-field min-w-0 flex-1 font-mono uppercase tracking-[0.18em]"
                />
                <button
                  type="submit"
                  disabled={!isOnline || joinCode.trim().length !== 6}
                  className="apple-btn-tinted min-h-[44px] shrink-0 px-4 text-[15px] bg-[var(--accent-tint)] text-[var(--accent-text)]"
                >
                  {t('joinRoomBtn')}
                </button>
              </div>
            </form>
          </div>

          {error && (
            <div role="alert" className="apple-banner bg-[var(--red-tint)] text-[var(--red-text)]">
              {error}
            </div>
          )}

          {/* Grouped Inset List Row for Persistent Browser Profile (writing.md: human-readable label) */}
          {profile && (
            <section aria-labelledby={`${uid}-profile-heading`}>
              <h2 id={`${uid}-profile-heading`} className="apple-section-header">
                {t('browserProfileSection')}
              </h2>
              <div className="apple-list">
                <div className="apple-list-row flex-wrap">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--green-tint)] text-[var(--green-text)]">
                      <FolderLock className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold text-[var(--label)]">
                        {t('browserProfileName')}
                      </p>
                      <p className="text-[13px] text-[var(--label-2)]">
                        {t('profileDesc')} ·{' '}
                        <span className="font-mono font-medium">
                          {((profile.profileBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--fill-2)] px-3 py-1.5 text-[12px] font-medium text-[var(--label-2)]">
                      <span
                        className={`status-dot ${
                          profile.activeRoomId ? 'bg-[var(--amber)]' : 'bg-[var(--green)]'
                        }`}
                        aria-hidden="true"
                      />
                      {profile.activeRoomId ? t('profileLocked') : t('profileReady')}
                    </span>
                    {!profile.activeRoomId && isOnline && (
                      <button
                        type="button"
                        disabled={resettingProfile}
                        onClick={() => void handleResetProfile()}
                        className="apple-btn-tinted apple-hit-target px-3 text-[13px] text-[var(--red-text)]"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('profileReset')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>
        {/* Recent Rooms Section — primary content first */}
        <section className="library-rooms" aria-labelledby={`${uid}-rooms-heading`}>
          <div className="flex items-center justify-between">
            <h2 id={`${uid}-rooms-heading`} className="apple-section-header">
              {isOnline ? t('recentRooms') : t('recentRoomsOffline')}
            </h2>
            <span className="px-4 pb-1.5 font-mono text-[13px] text-[var(--label-2)]">
              {rooms.length}
            </span>
          </div>

          {rooms.length === 0 ? (
            <div className="apple-card px-6 py-8 text-center">
              <Clapperboard size={32} className="mx-auto mb-3 text-[var(--label-2)]" aria-hidden="true" />
              <p className="text-[17px] font-semibold text-[var(--label)]">{t('noRoomsTitle')}</p>
              <p className="mt-1 text-[14px] text-[var(--label-2)]">
                {session?.role === 'host' ? t('noRoomsHost') : t('noRoomsGuest')}
              </p>
            </div>
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {rooms.map((r) => {
                const ownsRoom = session?.role === 'host' && session.userId === r.hostUserId;
                return (
                  <article
                    key={r.id}
                    className="apple-card group relative min-w-0 flex flex-col justify-between transition duration-200 hover:border-[var(--label-3)]"
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenRoom(r)}
                      className="flex flex-1 flex-col justify-between rounded-[22px] p-4 text-left"
                    >
                      <div className="w-full pr-10">
                        <span className="block truncate text-[17px] font-semibold leading-[22px] text-[var(--label)]">
                          {r.name}
                        </span>
                        <div className="mt-1.5 flex items-center gap-2">
                          <span className="rounded-full bg-[var(--accent-tint)] px-2.5 py-0.5 font-mono text-[12px] font-bold tracking-wider text-[var(--accent-text)]">
                            {r.code}
                          </span>
                          <span className="truncate text-[13px] text-[var(--label-2)]">
                            {t('hostedBy')}: {r.hostName}
                          </span>
                        </div>
                      </div>

                      <div className="mt-4 flex w-full items-center justify-between border-t border-[var(--separator)] pt-2.5 text-[13px] text-[var(--label-2)]">
                        <span>{isOnline ? t('clickToEnter') : t('viewOfflineNotes')}</span>
                        <ChevronRight
                          className="h-4 w-4 text-[var(--label-3)] transition group-hover:translate-x-0.5 group-hover:text-[var(--accent-text)]"
                          aria-hidden="true"
                        />
                      </div>
                    </button>

                    {ownsRoom && isOnline && (
                      <div className="absolute right-2.5 top-2.5">
                        <PullDownMenu
                          label={`${t('roomActions')} — ${r.name}`}
                          icon={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                          items={[
                            {
                              key: 'rename',
                              label: t('renameRoomBtn'),
                              icon: <Pencil className="h-4 w-4" aria-hidden="true" />,
                              onSelect: () => void handleRenameRoom(r),
                            },
                            {
                              key: 'regen',
                              label: t('regenCodeBtn'),
                              icon: <RefreshCw className="h-4 w-4" aria-hidden="true" />,
                              onSelect: () => void handleRegenerateCode(r),
                            },
                            {
                              key: 'delete',
                              label: t('deleteRoomBtn'),
                              icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
                              onSelect: () => void handleDeleteRoom(r),
                              destructive: true,
                              separatorBefore: true,
                            },
                          ]}
                        />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

      </main>

      {offlineRoom && (
        <OfflineReviewModal
          roomName={offlineRoom.room.name}
          annotations={offlineRoom.annotations}
          onClose={() => setOfflineRoom(null)}
        />
      )}

      <AccountSettingsModal open={accountOpen} onClose={() => setAccountOpen(false)} />
    </div>
  );
}
