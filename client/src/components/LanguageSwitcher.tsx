import { Languages } from 'lucide-react';
import { useI18nStore } from '../i18n/translations.js';

export function LanguageSwitcher() {
  const { lang, toggleLang } = useI18nStore();

  return (
    <button
      type="button"
      onClick={toggleLang}
      aria-label={lang === 'vi' ? 'Switch language to English' : 'Chuyển ngôn ngữ sang Tiếng Việt'}
      title="VI / EN"
      className="apple-btn-tinted apple-hit-target px-3 py-1.5 font-mono text-xs"
    >
      <Languages className="h-3.5 w-3.5 text-[var(--accent-text)]" />
      <span>{lang === 'vi' ? 'VI' : 'EN'}</span>
    </button>
  );
}
