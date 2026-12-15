import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useT } from '../i18n/translations.js';

const system = window.matchMedia('(prefers-color-scheme: dark)');
const root = document.documentElement;

export function ThemeToggle() {
  const { lang } = useT();
  const [dark, setDark] = useState(() => root.dataset.theme === 'dark');
  useEffect(() => {
    function followSystem() {
      if (root.dataset.manual) return;
      root.dataset.theme = system.matches ? 'dark' : 'light';
      setDark(system.matches);
    }
    followSystem();
    system.addEventListener('change', followSystem);
    return () => system.removeEventListener('change', followSystem);
  }, []);
  const label = lang === 'vi'
    ? dark ? 'Chuyển sang chế độ sáng' : 'Chuyển sang chế độ tối'
    : dark ? 'Switch to light mode' : 'Switch to dark mode';
  const Icon = dark ? Sun : Moon;
  return (
    <button type="button" className="apple-icon-btn theme-toggle" title={label} aria-label={label}
      onClick={() => {
        root.dataset.manual = 'true';
        root.dataset.theme = dark ? 'light' : 'dark';
        setDark(!dark);
        try { localStorage.setItem('fauve.theme', root.dataset.theme); } catch { /* Session only */ }
      }}>
      <Icon size={19} aria-hidden="true" />
    </button>
  );
}
