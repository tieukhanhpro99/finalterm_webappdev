/**
 * Fauve inks — the product's signature.
 *
 * Every room member gets one pure "Fauvist" ink, derived deterministically from their member key,
 * so the same person keeps the same colour on every device without any server state. The ink rings
 * the member's avatar and is the default colour of their laser and strokes, which lets everyone see
 * at a glance who is pointing at what.
 *
 * Inks are for non-text marks only (rings, dots, strokes). Never use them as text colour.
 */
export const INKS = [
  { id: 'vermilion', hex: '#FF5A1F', cssVar: 'var(--ink-vermilion)' },
  { id: 'cobalt', hex: '#2F6BFF', cssVar: 'var(--ink-cobalt)' },
  { id: 'viridian', hex: '#12B886', cssVar: 'var(--ink-viridian)' },
  { id: 'cadmium', hex: '#FFC21A', cssVar: 'var(--ink-cadmium)' },
  { id: 'madder', hex: '#E5337F', cssVar: 'var(--ink-madder)' },
  { id: 'violet', hex: '#7C4DFF', cssVar: 'var(--ink-violet)' },
] as const;

/** Drawing palette: the six inks plus white for marking dark footage. */
export const DRAW_PALETTE: string[] = [...INKS.map((i) => i.hex), '#FFFFFF'];

function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function inkFor(memberKey: string | null | undefined) {
  if (!memberKey) return INKS[0];
  return INKS[hash(memberKey) % INKS.length];
}

/** Hex value, for canvas strokes and laser colour. */
export function inkHexFor(memberKey: string | null | undefined): string {
  return inkFor(memberKey).hex;
}

/** Style object that sets the `--ink` custom property used by `.apple-avatar` and `.ink-dot`. */
export function inkStyle(memberKey: string | null | undefined): React.CSSProperties {
  return { ['--ink' as string]: inkFor(memberKey).cssVar } as React.CSSProperties;
}

/** One or two initials for an avatar. */
export function initialsOf(name: string | null | undefined): string {
  const clean = (name ?? '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return (parts[0].slice(0, 1) + parts[parts.length - 1].slice(0, 1)).toUpperCase();
}
