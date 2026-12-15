import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface PullDownItem {
  key: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  destructive?: boolean;
  separatorBefore?: boolean;
  hidden?: boolean;
}

interface Props {
  label: string;
  icon: ReactNode;
  items: PullDownItem[];
  /** Extra content rendered above the items (e.g. a status line). */
  header?: ReactNode;
  align?: 'left' | 'right';
  buttonClassName?: string;
}

/**
 * Pull-down button (pull-down-buttons.md): an icon button that reveals a short menu of actions.
 * Holds the toolbar overflow so the toolbar itself stays short (toolbars.md › Best practices).
 * Keyboard: Enter/Space opens, arrows move, Escape closes and returns focus.
 */
export function PullDownMenu({ label, icon, items, header, align = 'right', buttonClassName }: Props) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const visible = items.filter((i) => !i.hidden);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !btnRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
    return () => window.removeEventListener('pointerdown', onDown);
  }, [open]);

  const focusItem = (dir: 1 | -1) => {
    const nodes = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    );
    if (nodes.length === 0) return;
    const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
    nodes[(idx + dir + nodes.length) % nodes.length].focus();
  };

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        className={buttonClassName ?? 'apple-icon-btn'}
      >
        {icon}
      </button>

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              btnRef.current?.focus();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              focusItem(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              focusItem(-1);
            }
          }}
          className={`apple-glass apple-menu absolute top-[calc(100%+8px)] z-50 ${
            align === 'right' ? 'right-0' : 'left-0 origin-top-left'
          }`}
        >
          {header && <div className="px-3 pb-2 pt-1.5">{header}</div>}
          {header && <div className="apple-menu-separator" />}
          {visible.map((item) => (
            <div key={item.key}>
              {item.separatorBefore && <div className="apple-menu-separator" />}
              <button
                type="button"
                role="menuitem"
                data-destructive={item.destructive ? 'true' : undefined}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
                className="apple-menu-item"
              >
                <span className="flex-1">{item.label}</span>
                {item.icon && <span className="shrink-0 opacity-80">{item.icon}</span>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
