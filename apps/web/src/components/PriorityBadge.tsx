import type { EventPriority } from '@sagnex/contracts';

const PRIORITY_OPTIONS: ReadonlyArray<{ value: EventPriority; label: string }> = [
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' }
];

export function PriorityBadge({ priority }: { priority: EventPriority }) {
  if (priority === 'medium') return null;
  const label = priority === 'high' ? '高' : '低';
  return (
    <span className={`priority-badge priority-${priority}`} aria-label={`${label}优先级`}>
      {label}
    </span>
  );
}

export function PrioritySegmented({
  value,
  onChange,
  disabled = false,
  ariaLabel = '优先级'
}: {
  value: EventPriority;
  onChange: (priority: EventPriority) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div className="segmented priority-segmented" role="group" aria-label={ariaLabel}>
      {PRIORITY_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'selected' : ''}
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
