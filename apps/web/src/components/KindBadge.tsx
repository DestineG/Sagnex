import type { EventKind } from '@sagnex/contracts';
import { eventKindShortText, eventKindText } from '../api';

const KIND_OPTIONS: ReadonlyArray<{ value: EventKind; label: string; shortLabel: string }> = [
  { value: 'project', label: eventKindText.project, shortLabel: eventKindShortText.project },
  { value: 'domain', label: eventKindText.domain, shortLabel: eventKindShortText.domain },
  { value: 'practice', label: eventKindText.practice, shortLabel: eventKindShortText.practice },
  { value: 'collection', label: eventKindText.collection, shortLabel: eventKindShortText.collection }
];

export function KindBadge({ kind, showProject = false }: { kind: EventKind; showProject?: boolean }) {
  if (kind === 'project' && !showProject) return null;
  return (
    <span className={`kind-badge kind-${kind}`} aria-label={`类型：${eventKindText[kind]}`}>
      {eventKindShortText[kind]}
    </span>
  );
}

export function KindSegmented({
  value,
  onChange,
  disabled = false,
  compact = false,
  ariaLabel = '事件类型'
}: {
  value: EventKind;
  onChange: (kind: EventKind) => void;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div className={compact ? 'segmented kind-segmented compact' : 'segmented kind-segmented'} role="group" aria-label={ariaLabel}>
      {KIND_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'selected' : ''}
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {compact ? option.shortLabel : option.label}
        </button>
      ))}
    </div>
  );
}
