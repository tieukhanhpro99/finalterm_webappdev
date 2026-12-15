import { Sheet } from './Sheet.js';
import { inkStyle, initialsOf } from '../lib/ink.js';
import { useState } from 'react';
import { Check, LogOut, ShieldCheck, User, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuthStore } from '../stores/authStore.js';
import { useT } from '../i18n/translations.js';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function AccountSettingsModal({ open, onClose }: Props) {
  if (!open) return null;
  return <AccountSettings onClose={onClose} />;
}

function AccountSettings({ onClose }: Pick<Props, 'onClose'>) {
  const [security, setSecurity] = useState(false);
  const { session, setSession } = useAuthStore();
  const { t } = useT();

  const [displayName, setDisplayName] = useState(session?.displayName ?? '');
  const [email, setEmail] = useState(session?.email ?? '');
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);

  const [revokingOthers, setRevokingOthers] = useState(false);

  if (!session || session.role !== 'host') return null;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    setSavingProfile(true);
    try {
      const res = await api.updateAccount({
        displayName: displayName.trim(),
        email: email.trim() || null,
      });
      setSession(res.session);
      setProfileMsg(t('accountSaved'));
    } catch (err: unknown) {
      setProfileErr(err instanceof Error ? err.message : 'Lỗi cập nhật.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    setPwErr(null);
    if (newPassword.length < 6) {
      setPwErr(t('passwordMinError'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwErr(t('passwordMismatch'));
      return;
    }
    setSavingPw(true);
    try {
      const res = await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMsg(`${t('passwordChanged')} (${res.revokedOtherSessions})`);
    } catch (err: unknown) {
      setPwErr(err instanceof Error ? err.message : 'Lỗi đổi mật khẩu.');
    } finally {
      setSavingPw(false);
    }
  };

  const handleRevokeOthers = async () => {
    setRevokingOthers(true);
    setPwErr(null);
    setPwMsg(null);
    try {
      const res = await api.logoutAllOtherDevices();
      setPwMsg(`${t('revokedSessionsMsg')}: ${res.revokedOtherSessions}`);
    } catch (err: unknown) {
      setPwErr(err instanceof Error ? err.message : 'Lỗi thu hồi phiên.');
    } finally {
      setRevokingOthers(false);
    }
  };

  return (
    <Sheet titleId="account-title" className="account-sheet" onDismiss={onClose}>
      <header className="sheet-title">
        <h2 id="account-title">{t('accountSettingsTitle')}</h2>
        <button type="button" onClick={onClose} aria-label={t('closePanel')} className="apple-icon-btn">
          <X size={19} />
        </button>
      </header>
      <div className="account-body">
        <aside>
          <div className="account-identity">
            <span className="apple-avatar" style={inkStyle(session.memberKey)} aria-hidden="true">
              {initialsOf(session.displayName)}
            </span>
            <div className="min-w-0">
              <strong className="block truncate text-lg">{session.displayName}</strong>
              <span className="block truncate text-sm text-[var(--label-2)]">@{session.username}</span>
            </div>
          </div>
          <div role="group" aria-label={t('accountBtn')} className="account-nav">
            <button type="button" aria-pressed={!security} onClick={() => setSecurity(false)}>
              <User size={18} />
              {t('personalInfo')}
            </button>
            <button type="button" aria-pressed={security} onClick={() => setSecurity(true)}>
              <ShieldCheck size={18} />
              {t('security')}
            </button>
          </div>
        </aside>
        <section>
          <form hidden={security} onSubmit={handleSaveProfile}>
            <h3>{t('personalInfo')}</h3>
            <label>
              {t('displayNameLabel')}
              <input
                type="text"
                required
                maxLength={40}
                autoComplete="name"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setProfileMsg(null);
                }}
                className="apple-field"
              />
            </label>
            <label>
              {t('emailOptionalLabel')}
              <input
                type="email"
                autoComplete="email"
                value={email}
                placeholder="name@example.com"
                onChange={(e) => {
                  setEmail(e.target.value);
                  setProfileMsg(null);
                }}
                className="apple-field"
              />
            </label>
            {profileErr && <p role="alert">{profileErr}</p>}
            {profileMsg && (
              <p role="status">
                <Check size={17} />
                {profileMsg}
              </p>
            )}
            <button
              type="submit"
              disabled={savingProfile || !displayName.trim()}
              className="apple-btn-prominent"
            >
              {savingProfile ? t('processing') : t('saveProfileBtn')}
            </button>
          </form>
          <form hidden={!security} onSubmit={handleChangePassword}>
            <h3>{t('changePasswordBtn')}</h3>
            {(
              [
                ['currentPasswordPlaceholder', currentPassword, setCurrentPassword],
                ['newPasswordPlaceholder', newPassword, setNewPassword],
                ['confirmPasswordPlaceholder', confirmPassword, setConfirmPassword],
              ] as const
            ).map(([key, value, update], index) => (
              <label key={key}>
                {t(key)}
                <input
                  type="password"
                  required
                  minLength={index === 0 ? undefined : 6}
                  autoComplete={index === 0 ? 'current-password' : 'new-password'}
                  value={value}
                  onChange={(e) => {
                    update(e.target.value);
                    setPwMsg(null);
                  }}
                  className="apple-field"
                />
              </label>
            ))}
            <p className="text-sm text-[var(--label-2)]">{t('securityHint')}</p>
            {pwErr && <p role="alert">{pwErr}</p>}
            {pwMsg && (
              <p role="status">
                <Check size={17} />
                {pwMsg}
              </p>
            )}
            <button type="submit" disabled={savingPw || revokingOthers} className="apple-btn-prominent">
              {savingPw ? t('processing') : t('changePasswordBtn')}
            </button>
            <button
              type="button"
              disabled={savingPw || revokingOthers}
              onClick={handleRevokeOthers}
              className="apple-btn-tinted bg-[var(--red-tint)] text-[var(--red-text)]"
            >
              <LogOut size={17} />
              {t('logoutOtherDevicesBtn')}
            </button>
          </form>
        </section>
      </div>
    </Sheet>
  );
}
