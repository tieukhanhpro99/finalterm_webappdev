import { useState } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  Check,
  Eraser,
  Highlighter,
  Pencil,
  Sparkles,
  Square,
  Undo2,
} from 'lucide-react';
import { useT } from '../i18n/translations.js';
import { DRAW_PALETTE } from '../lib/ink.js';
import type { DrawTool } from '../stores/roomStore.js';

interface Props {
  compact: boolean;
  tool: DrawTool;
  color: string;
  width: number;
  hasStrokes: boolean;
  onTool: (tool: DrawTool) => void;
  onColor: (color: string) => void;
  onWidth: (width: number) => void;
  onUndo: () => void;
  onClear: () => void;
  onSave?: () => void;
}

export function DrawingTools({
  compact,
  tool,
  color,
  width,
  hasStrokes,
  onTool,
  onColor,
  onWidth,
  onUndo,
  onClear,
  onSave,
}: Props) {
  const { t, lang } = useT();
  const [expanded, setExpanded] = useState(false);
  const names =
    lang === 'vi'
      ? ['Cam', 'Xanh dương', 'Xanh lá', 'Vàng', 'Hồng', 'Tím', 'Trắng']
      : ['Orange', 'Blue', 'Green', 'Yellow', 'Pink', 'Purple', 'White'];
  return (
    <div
      className={compact ? 'drawing-tools cinema-tools' : 'drawing-tools'}
      role="group"
      aria-label={t('annotateMode')}
      onKeyDown={(e) => {
        if (expanded && e.key === 'Escape') {
          e.stopPropagation();
          setExpanded(false);
        }
      }}
    >
      <div className="drawing-row">
        <div className="tool-choices">
          {(
            [
              ['laser', Sparkles, t('laserTool')],
              ['pen', Pencil, t('penTool')],
              ['highlighter', Highlighter, t('highlighterTool')],
              ['arrow', ArrowUpRight, t('arrowTool')],
              ['rect', Square, t('rectTool')],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={tool === id}
              title={label}
              aria-label={label}
              onClick={() => {
                onTool(id);
                setExpanded(false);
              }}
            >
              <Icon size={19} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="stroke-actions">
          <button
            type="button"
            aria-expanded={expanded}
            title={t('inkOptions')}
            aria-label={t('inkOptions')}
            onClick={() => setExpanded(!expanded)}
          >
            <span className="ink-preview" style={{ background: color }} />
            <span style={{ width: 19, height: width, borderRadius: 6, background: 'currentColor' }} />
          </button>
          <button
            type="button"
            disabled={!hasStrokes}
            title={t('undoStroke')}
            aria-label={t('undoStroke')}
            onClick={onUndo}
          >
            <Undo2 size={19} />
          </button>
          <button
            type="button"
            disabled={!hasStrokes}
            title={t('clearStrokes')}
            aria-label={t('clearStrokes')}
            onClick={onClear}
          >
            <Eraser size={19} />
          </button>
          {onSave && (
            <button
              type="button"
              className="apple-btn-prominent"
              disabled={!hasStrokes}
              onClick={onSave}
            >
              <BookmarkPlus size={17} />
              {t('saveNoteBtn')}
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="ink-options">
          <div className="swatches">
            {DRAW_PALETTE.map((ink, index) => (
              <button
                type="button"
                key={ink}
                title={names[index]}
                aria-label={names[index]}
                aria-pressed={color === ink}
                onClick={() => onColor(ink)}
              >
                <span style={{ background: ink }}>
                  {color === ink && (
                    <Check
                      size={16}
                      strokeWidth={3}
                      color={index === 1 || index === 5 ? 'white' : 'black'}
                    />
                  )}
                </span>
              </button>
            ))}
          </div>
          <div className="widths">
            {(
              [
                [2, t('thinStroke')],
                [4, t('mediumStroke')],
                [8, t('thickStroke')],
              ] as const
            ).map(([size, label]) => (
              <button
                type="button"
                key={size}
                aria-pressed={width === size}
                onClick={() => onWidth(size)}
              >
                <span style={{ height: size }} />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
