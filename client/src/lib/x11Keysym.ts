const NAMED_KEYSYMS: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Pause: 0xff13,
  ScrollLock: 0xff14,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  NumLock: 0xff7f,
  F1: 0xffbe,
  F2: 0xffbf,
  F3: 0xffc0,
  F4: 0xffc1,
  F5: 0xffc2,
  F6: 0xffc3,
  F7: 0xffc4,
  F8: 0xffc5,
  F9: 0xffc6,
  F10: 0xffc7,
  F11: 0xffc8,
  F12: 0xffc9,
  Shift: 0xffe1,
  ShiftLeft: 0xffe1,
  ShiftRight: 0xffe2,
  Control: 0xffe3,
  ControlLeft: 0xffe3,
  ControlRight: 0xffe4,
  CapsLock: 0xffe5,
  Alt: 0xffe9,
  AltLeft: 0xffe9,
  AltRight: 0xffea,
  Meta: 0xffeb,
  MetaLeft: 0xffeb,
  MetaRight: 0xffec,
};

/**
 * Maps a DOM KeyboardEvent (`key`, optional `code`) to an X11 KeySym value
 * understood by Neko's `control/keydown` & `control/keyup` events.
 */
export function domKeyToX11Keysym(e: { key: string; code?: string }): number | null {
  if (!e.key) return null;
  if (e.key === ' ') return 0x0020;

  if (e.code && NAMED_KEYSYMS[e.code] !== undefined) {
    return NAMED_KEYSYMS[e.code];
  }

  if (NAMED_KEYSYMS[e.key] !== undefined) {
    return NAMED_KEYSYMS[e.key];
  }

  // Single Unicode character (ASCII 0x20..0x7E or Unicode 0x01000000 | cp)
  const chars = Array.from(e.key);
  if (chars.length === 1) {
    const cp = chars[0].codePointAt(0);
    if (cp === undefined) return null;
    if (cp >= 0x20 && cp <= 0x7e) {
      return cp;
    }
    if (cp >= 0xa0) {
      return 0x01000000 | cp;
    }
  }

  return null;
}
