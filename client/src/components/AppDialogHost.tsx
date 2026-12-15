import { useEffect, useId, useRef, useState } from 'react';
import { useDialogStore } from '../stores/dialogStore.js';
import { useT } from '../i18n/translations.js';

/**
 * Renders the in-app alert queued through confirmDialog() / promptDialog().
 * alerts.md › Buttons: Cancel on the leading side, the action on the trailing side,
 * destructive actions in the destructive style, Escape cancels, Enter confirms.
 */
export function AppDialogHost() {
  const current = useDialogStore((s) => s.current);
  const settle = useDialogStore((s) => s.settle);
  const { t } = useT();
  const titleId = useId();
  const msgId = useId();
  const [value, setValue] = useState('');
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!current) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    if (current.kind === 'prompt') {
      setValue(current.options.defaultValue ?? '');
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else {
      requestAnimationFrame(() => confirmRef.current?.focus());
    }
    return () => {
      restoreFocusRef.current?.focus?.();
    };
  }, [current]);

  if (!current) return null;

  const close = (ok: boolean) => {
    if (current.kind === 'confirm') current.resolve(ok);
    else current.resolve(ok ? value.trim() || null : null);
    settle();
  };

  const opts = current.options;
  const destructive = current.kind === 'confirm' && current.options.destructive;
  const confirmDisabled = current.kind === 'prompt' && !value.trim();

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close(false);
        }
      }}
    >
      <div className="apple-scrim" onClick={() => close(false)} aria-hidden="true" />
      <form
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={opts.message ? msgId : undefined}
        className="apple-glass apple-alert relative"
        onSubmit={(e) => {
          e.preventDefault();
          if (!confirmDisabled) close(true);
        }}
      >
        <h2 id={titleId} className="apple-alert-title">
          {opts.title}
        </h2>
        {opts.message && (
          <p id={msgId} className="apple-alert-message">
            {opts.message}
          </p>
        )}

        {current.kind === 'prompt' && (
          <div className="mt-4 text-left">
            {current.options.inputLabel && (
              <label htmlFor={`${titleId}-input`} className="apple-label">
                {current.options.inputLabel}
              </label>
            )}
            <input
              id={`${titleId}-input`}
              ref={inputRef}
              type="text"
              value={value}
              maxLength={current.options.maxLength}
              placeholder={current.options.placeholder}
              onChange={(e) => setValue(e.target.value)}
              className="apple-field"
            />
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" onClick={() => close(false)} className="apple-btn-tinted w-full">
            {opts.cancelLabel ?? t('cancelBtn')}
          </button>
          <button
            ref={confirmRef}
            type="submit"
            disabled={confirmDisabled}
            className={`${destructive ? 'apple-btn-destructive' : 'apple-btn-prominent'} w-full`}
          >
            {opts.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
