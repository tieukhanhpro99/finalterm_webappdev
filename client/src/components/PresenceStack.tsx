import { inkStyle, initialsOf } from '../lib/ink.js';

interface Member {
  memberKey: string;
  displayName: string;
  online?: boolean;
}

interface Props {
  members: Member[];
  max?: number;
  label: string;
}

/**
 * Presence stack: who is in the room, each ringed in their Fauve ink.
 * The same ink colours that member's laser and strokes on the stage.
 */
export function PresenceStack({ members, max = 4, label }: Props) {
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;

  return (
    <div
      className="flex items-center pl-1"
      role="group"
      aria-label={`${members.length} ${label}: ${members.map((m) => m.displayName).join(', ')}`}
    >
      {shown.map((m, i) => (
        <span
          key={m.memberKey}
          className="apple-avatar"
          style={{ ...inkStyle(m.memberKey), marginLeft: i === 0 ? 0 : -4, zIndex: max - i }}
          title={m.displayName}
          aria-hidden="true"
        >
          {initialsOf(m.displayName)}
        </span>
      ))}
      {extra > 0 && (
        <span
          className="apple-avatar"
          style={{ marginLeft: -4, ['--ink' as string]: 'var(--separator)' }}
          aria-hidden="true"
        >
          +{extra}
        </span>
      )}
    </div>
  );
}
