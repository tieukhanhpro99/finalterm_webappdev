import { useId, useState } from 'react';
import { Download, Eye, EyeOff, Film, WifiOff } from 'lucide-react';
import { useAuthStore } from '../stores/authStore.js';
import { usePWA } from '../hooks/usePWA.js';
import { useT } from '../i18n/translations.js';
import { LanguageSwitcher } from '../components/LanguageSwitcher.js';
import { INKS } from '../lib/ink.js';

interface Props {
  initialJoinCode?: string;
  onAuthenticated: (redirectRoomCode?: string) => void;
}

type Tab = 'login' | 'register' | 'guest';

export function AuthPage({ initialJoinCode, onAuthenticated }: Props) {
  const { login, register, guestJoin } = useAuthStore();
  const { canInstall, promptInstall, isOnline } = usePWA();
  const { t } = useT();
  const uid = useId();

  const [tab, setTab] = useState<Tab>(initialJoinCode ? 'guest' : 'login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [roomCode, setRoomCode] = useState(initialJoinCode ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (tab === 'login') {
        await login(username, password);
        onAuthenticated(initialJoinCode);
      } else if (tab === 'register') {
        await register(username, password, displayName || username, email.trim() || undefined);
        onAuthenticated(initialJoinCode);
      } else {
        const res = await guestJoin(roomCode, displayName);
        onAuthenticated(res.code);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Thao tác thất bại.');
    } finally {
      setBusy(false);
    }
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: 'login', label: t('loginTab') },
    { key: 'register', label: t('registerTab') },
    { key: 'guest', label: t('guestTab') },
  ];

  const fieldId = (name: string) => `${uid}-${name}`;
  const errorId = `${uid}-error`;

  return (
    <div className="relative flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      {/* Utility controls stay out of the way, top trailing corner */}
      <div
        className="flex items-center justify-end gap-2 px-4 pt-3"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        {canInstall && (
          <button
            type="button"
            onClick={() => void promptInstall()}
            className="apple-btn-tinted apple-hit-target px-3 text-[13px]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('installPwa')}
          </button>
        )}
        <LanguageSwitcher />
      </div>

      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-10 pt-4">
        <div className="w-full max-w-[400px]">
          {/* Welcome: the one place the brand is allowed to speak (branding.md › Best practices) */}
          <div className="mb-7 flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-[18px] bg-[var(--accent-fill)] text-white shadow-[0_6px_20px_rgba(200,70,0,0.28)]">
              <Film className="h-8 w-8" aria-hidden="true" />
            </div>
            <h1
              className="mt-4 text-[34px] font-bold leading-[41px] tracking-tight text-[var(--label)]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Fauve
            </h1>
            <p className="mt-1 text-[15px] text-[var(--label-2)]">{t('brandTagline')}</p>
            {/* Signature: the six Fauve inks every member draws with */}
            <div className="mt-3 flex items-center gap-1.5" aria-hidden="true">
              {INKS.map((ink) => (
                <span key={ink.id} className="ink-dot" style={{ ['--ink' as string]: ink.cssVar }} />
              ))}
            </div>
          </div>

          {!isOnline && (
            <div
              role="status"
              className="apple-banner mb-4 bg-[var(--amber-tint)] text-[var(--amber-text)]"
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('offlineBanner')}</span>
            </div>
          )}

          <div className="apple-card p-5 sm:p-6">
            <div role="tablist" aria-label="Fauve" className="apple-segmented mb-5 grid w-full grid-cols-3">
              {tabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  aria-controls={`${uid}-panel`}
                  onClick={() => {
                    setTab(key);
                    setError(null);
                  }}
                  className="apple-segmented-btn min-h-[32px] px-2"
                >
                  {label}
                </button>
              ))}
            </div>

            <form
              id={`${uid}-panel`}
              role="tabpanel"
              onSubmit={handleSubmit}
              className="space-y-4"
              noValidate={false}
            >
              {tab !== 'guest' ? (
                <>
                  <div>
                    <label htmlFor={fieldId('user')} className="apple-label">
                      {tab === 'login' ? t('loginIdentifierLabel') : t('usernameLabel')}
                    </label>
                    <input
                      id={fieldId('user')}
                      type="text"
                      required
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={tab === 'login' ? 'minh_uit / name@example.com' : 'minh_uit'}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? errorId : undefined}
                      className="apple-field"
                    />
                  </div>

                  {tab === 'register' && (
                    <>
                      <div>
                        <label htmlFor={fieldId('name')} className="apple-label">
                          {t('displayNameLabel')}
                        </label>
                        <input
                          id={fieldId('name')}
                          type="text"
                          autoComplete="name"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="Nguyễn Văn Minh"
                          className="apple-field"
                        />
                      </div>
                      <div>
                        <label htmlFor={fieldId('email')} className="apple-label">
                          {t('emailOptionalLabel')}
                        </label>
                        <input
                          id={fieldId('email')}
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          autoCapitalize="none"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@example.com"
                          className="apple-field"
                        />
                      </div>
                    </>
                  )}

                  <div>
                    <label htmlFor={fieldId('pass')} className="apple-label">
                      {t('passwordLabel')}
                    </label>
                    <div className="relative">
                      <input
                        id={fieldId('pass')}
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        className="apple-field pr-12"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                        aria-pressed={showPassword}
                        className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-[var(--label-2)] hover:bg-[var(--fill-2)] hover:text-[var(--label)]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label htmlFor={fieldId('code')} className="apple-label">
                      {t('roomCodeLabel')}
                    </label>
                    <input
                      id={fieldId('code')}
                      type="text"
                      required
                      maxLength={6}
                      autoComplete="off"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      value={roomCode}
                      onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                      placeholder="A7K9P2"
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? errorId : undefined}
                      className="apple-field font-mono text-[17px] uppercase tracking-[0.2em]"
                    />
                  </div>
                  <div>
                    <label htmlFor={fieldId('guest')} className="apple-label">
                      {t('guestNameLabel')}
                    </label>
                    <input
                      id={fieldId('guest')}
                      type="text"
                      required
                      autoComplete="nickname"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Thành viên B"
                      className="apple-field"
                    />
                  </div>
                </>
              )}

              {error && (
                <p
                  id={errorId}
                  role="alert"
                  className="apple-banner bg-[var(--red-tint)] text-[var(--red-text)]"
                >
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="apple-btn-prominent min-h-[48px] w-full text-[17px]"
              >
                {busy && <span className="apple-spinner h-4 w-4 border-white/40 border-t-white" aria-hidden="true" />}
                {busy
                  ? t('processing')
                  : tab === 'login'
                    ? t('loginBtn')
                    : tab === 'register'
                      ? t('registerBtn')
                      : t('guestBtn')}
              </button>
            </form>
          </div>
        </div>
      </main>
    </div>
  );
}
