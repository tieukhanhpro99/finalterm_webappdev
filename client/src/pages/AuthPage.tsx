import { ThemeToggle } from '../components/ThemeToggle.js';
import { useId, useState } from 'react';
import { Download, Eye, EyeOff, ArrowRight, LockKeyhole, UserRound, WifiOff } from 'lucide-react';
import { useAuthStore } from '../stores/authStore.js';
import { usePWA } from '../hooks/usePWA.js';
import { useT } from '../i18n/translations.js';
import { LanguageSwitcher } from '../components/LanguageSwitcher.js';
import { FauveBrand } from '../components/FauveBrand.js';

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
    <div className="auth-layout">
      <aside className="poster">
        <svg className="poster-art" viewBox="0 0 800 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <image href="/dusk.webp" width="800" height="1000" />
          <path d="M403 584C338 558 269 637 288 695S448 735 451 647C453 600 417 574 380 573"
            fill="none" stroke="#fff4ad" strokeWidth="5" strokeLinecap="round" />
          <g transform="translate(438 695)">
            <path d="M0 0L12 37L19 20L36 14Z" fill="#5041cd" stroke="white" strokeWidth="3" strokeLinejoin="round"/>
            <rect x="26" y="26" width="80" height="39" rx="18" fill="#5041cd"/>
            <text x="66" y="53" textAnchor="middle" fontSize="22" fontWeight="600" fill="white">Linh</text>
          </g>
        </svg>
        <FauveBrand />
        <div className="poster-caption">
          <p>{t('watchTitle')}</p>
          <span>{t('watchDescription')}</span>
        </div>
      </aside>
      <div className="auth-column">
        <div className="auth-tools">
          <div className="mr-auto min-[880px]:hidden"><FauveBrand /></div>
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
          <ThemeToggle />
          <LanguageSwitcher />
        </div>

        <main className="auth-form">
          <h1>{tab === 'login' ? t('welcome') : tab === 'register' ? t('registerBtn') : t('guestBtn')}</h1>
          <p className="mb-7 mt-2 text-[var(--label-2)]">
            {tab === 'login' ? t('welcomeHint') : tab === 'register' ? t('registerHint') : t('guestHint')}
          </p>
          {!isOnline && (
            <div
              role="status"
              className="apple-banner mb-4 bg-[var(--amber-tint)] text-[var(--amber-text)]"
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('offlineBanner')}</span>
            </div>
          )}

          <div>
            <div role="group" aria-label="Fauve" className="apple-segmented mb-5 grid w-full grid-cols-3">
              {tabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  aria-pressed={tab === key}
                  aria-controls={`${uid}-panel`}
                  onClick={() => {
                    setTab(key);
                    setShowPassword(false);
                    setError(null);
                  }}
                  className="apple-segmented-btn min-h-[44px] px-1"
                >
                  {label}
                </button>
              ))}
            </div>

            <form
              id={`${uid}-panel`}
              aria-busy={busy}
              onSubmit={handleSubmit}
              className="space-y-5"
              noValidate={false}
            >
              {tab !== 'guest' ? (
                <>
                  <div>
                    <label htmlFor={fieldId('user')} className="apple-label">
                      {tab === 'login' ? t('loginIdentifierLabel') : t('usernameLabel')}
                    </label>
                    <div className="relative">
                      <UserRound aria-hidden="true" className="field-icon" />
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
                        placeholder={tab === 'login' ? t('enterIdentifier') : 'minh_uit'}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        className="apple-field pl-11"
                      />
                    </div>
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
                      <LockKeyhole aria-hidden="true" className="field-icon" />
                      <input
                        placeholder={tab === 'register' ? t('passwordHint') : t('enterPassword')}
                        id={fieldId('pass')}
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={6}
                        autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        className="apple-field pl-11 pr-12"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? t('hidePass') : t('showPass')}
                        aria-pressed={showPassword}
                        className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-[var(--label-2)] hover:bg-[var(--fill-2)] hover:text-[var(--label)]"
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
                      minLength={6}
                      maxLength={6}
                      autoComplete="off"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      value={roomCode}
                      onChange={(e) => setRoomCode(e.target.value.trim().toUpperCase())}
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
                {!busy && <ArrowRight size={19} aria-hidden="true" />}
              </button>
            </form>
          </div>
        </main>
      </div>
    </div>
  );
}
