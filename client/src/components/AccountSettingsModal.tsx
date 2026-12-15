import { useEffect, useState } from 'react';
import { Check, KeyRound, LogOut, Mail, ShieldCheck, User, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuthStore } from '../stores/authStore.js';
import { useT } from '../i18n/translations.js';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function AccountSettingsModal({ open, onClose }: Props) {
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

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open || !session || session.role !== 'host') return null;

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
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <div className="apple-scrim" onClick={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-settings-title"
        className="apple-sheet sm:apple-card relative z-10 max-h-[92vh] w-full max-w-lg overflow-y-auto px-5 pb-6 pt-2 sm:p-6"
      >
        <div className="apple-sheet-grabber sm:hidden" />

        <div className="flex items-center justify-between border-b border-[var(--separator)] py-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-[var(--accent-text)]" />
            <h2 id="account-settings-title" className="text-[17px] font-bold text-[var(--label)]">
              {t('accountSettingsTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng cài đặt tài khoản"
            className="apple-icon-btn"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Profile & Email Form */}
        <form
          onSubmit={handleSaveProfile}
          className="mt-4 space-y-3.5 border-b border-[var(--separator)] pb-5"
        >
          <p className="text-[13px] text-[var(--label-2)]">
            Username: <span className="font-mono font-medium text-[var(--label)]">{session.username}</span>
          </p>

          <div>
            <label
              htmlFor="account-display-name"
              className="apple-label flex items-center gap-1.5"
            >
              <User className="h-3.5 w-3.5" /> {t('displayNameLabel')}
            </label>
            <input
              id="account-display-name"
              type="text"
              required
              maxLength={40}
              autoComplete="name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="apple-field"
            />
          </div>

          <div>
            <label
              htmlFor="account-email"
              className="apple-label flex items-center gap-1.5"
            >
              <Mail className="h-3.5 w-3.5" /> {t('emailLabel')}
            </label>
            <input
              id="account-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="apple-field"
            />
          </div>

          {profileErr && (
            <p className="text-[13px] font-medium text-[var(--red-text)]">{profileErr}</p>
          )}
          {profileMsg && (
            <p className="flex items-center gap-1 text-[13px] font-medium text-[var(--green-text)]">
              <Check className="h-4 w-4" /> {profileMsg}
            </p>
          )}

          <button
            type="submit"
            disabled={savingProfile}
            className="apple-btn-prominent px-5 text-[13px]"
          >
            {savingProfile ? t('processing') : t('saveProfileBtn')}
          </button>
        </form>

        {/* Change Password & Sessions */}
        <form onSubmit={handleChangePassword} className="mt-5 space-y-3">
          <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--label)]">
            <KeyRound className="h-4 w-4 text-[var(--amber-text)]" />
            <span>{t('changePasswordTitle')}</span>
          </div>

          <div>
            <label htmlFor="account-current-password" className="sr-only">
              {t('currentPasswordPlaceholder')}
            </label>
            <input
              id="account-current-password"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('currentPasswordPlaceholder')}
              className="apple-field"
            />
          </div>
          <div>
            <label htmlFor="account-new-password" className="sr-only">
              {t('newPasswordPlaceholder')}
            </label>
            <input
              id="account-new-password"
              type="password"
              required
              minLength={6}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('newPasswordPlaceholder')}
              className="apple-field"
            />
          </div>
          <div>
            <label htmlFor="account-confirm-password" className="sr-only">
              {t('confirmPasswordPlaceholder')}
            </label>
            <input
              id="account-confirm-password"
              type="password"
              required
              minLength={6}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t('confirmPasswordPlaceholder')}
              className="apple-field"
            />
          </div>

          {pwErr && <p className="text-[13px] font-medium text-[var(--red-text)]">{pwErr}</p>}
          {pwMsg && (
            <p className="flex items-center gap-1 text-[13px] font-medium text-[var(--green-text)]">
              <Check className="h-4 w-4" /> {pwMsg}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="submit"
              disabled={savingPw}
              className="apple-btn-tinted px-4 text-[13px]"
            >
              {savingPw ? t('processing') : t('changePasswordBtn')}
            </button>

            <button
              type="button"
              disabled={revokingOthers}
              onClick={() => void handleRevokeOthers()}
              className="apple-btn-tinted bg-[var(--red-tint)] px-3.5 text-[13px] text-[var(--red-text)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              {t('logoutOtherDevicesBtn')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
