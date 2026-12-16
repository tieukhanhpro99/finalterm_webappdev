import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { useAuthStore } from './stores/authStore.js';
import { resetFauveSocket } from './lib/socket.js';
import { AuthPage } from './pages/AuthPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { AppDialogHost } from './components/AppDialogHost.js';
import { useT } from './i18n/translations.js';

const RoomPage = lazy(async () => {
  const { RoomPage } = await import('./pages/RoomPage.js');
  return { default: RoomPage };
});

function getInitialQueryParams() {
  const params = new URLSearchParams(window.location.search);
  return {
    join: params.get('join')?.toUpperCase() || undefined,
    room: params.get('room')?.toUpperCase() || undefined,
  };
}

export function App() {
  const { session, initialized, fetchMe } = useAuthStore();
  const { t, lang } = useT();
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const initial = getInitialQueryParams();

  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(
    initial.room ?? null
  );
  const [pendingJoinCode, setPendingJoinCode] = useState<string | undefined>(
    initial.join
  );

  useEffect(() => {
    void fetchMe();
  }, [fetchMe]);

  const openRoom = useCallback((code: string) => {
    const clean = code.trim().toUpperCase();
    setActiveRoomCode(clean);
    setPendingJoinCode(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete('join');
    url.searchParams.set('room', clean);
    window.history.replaceState({}, '', url.toString());
  }, []);

  useEffect(() => {
    if (initialized && session && pendingJoinCode && !activeRoomCode) {
      openRoom(pendingJoinCode);
    }
  }, [initialized, session, pendingJoinCode, activeRoomCode, openRoom]);

  const backToDashboard = () => {
    setActiveRoomCode(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    url.searchParams.delete('join');
    window.history.replaceState({}, '', url.toString());
  };

  const loading = (
    <div
      role="status"
      className="flex h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg-grouped)] text-[15px] text-[var(--label-2)]"
    >
      <span className="apple-spinner" aria-hidden="true" />
      {t('loadingApp')}
    </div>
  );

  return (
    <>
      <Suspense fallback={loading}>{initialized ? renderScreen() : loading}</Suspense>
      <AppDialogHost />
    </>
  );

  function renderScreen() {
    if (!session) {
      return (
        <AuthPage
          initialJoinCode={pendingJoinCode ?? activeRoomCode ?? undefined}
          onAuthenticated={(redirectCode) => {
            if (redirectCode) {
              openRoom(redirectCode);
            }
          }}
        />
      );
    }

    if (activeRoomCode) {
      return (
        <RoomPage
          roomCode={activeRoomCode}
          onBack={backToDashboard}
          onRequireGuestJoin={(code) => {
            if (session.role === 'guest') {
              resetFauveSocket();
              useAuthStore.setState({ session: null });
              const url = new URL(window.location.href);
              url.searchParams.delete('room');
              window.history.replaceState({}, '', url.toString());
              setPendingJoinCode(code);
              setActiveRoomCode(null);
            } else {
              backToDashboard();
            }
          }}
        />
      );
    }

    return <DashboardPage onOpenRoom={openRoom} />;
  }
}
export default App;
