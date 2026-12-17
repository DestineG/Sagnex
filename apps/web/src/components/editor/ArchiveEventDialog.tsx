import { useState, type FormEvent } from 'react';
import { Dialog } from '../Dialog';

interface ArchiveEventDialogProps {
  eventTitle: string;
  initialSummary: string | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (summary: string | null) => Promise<void>;
}

export function ArchiveEventDialog({ eventTitle, initialSummary, busy, onClose, onConfirm }: ArchiveEventDialogProps) {
  const [summary, setSummary] = useState(initialSummary ?? '');
  const [error, setError] = useState('');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    try {
      await onConfirm(summary.trim() ? summary.trim() : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '归档失败');
    }
  }

  return (
    <Dialog
      title={`归档事件「${eventTitle}」`}
      onClose={onClose}
      onSubmit={(e) => void handleSubmit(e)}
      submitLabel="确认归档"
      busy={busy}
    >
      <p className="muted">
        归档后该事件将自动移出当前 Focus，且不再允许修改（随时可恢复）；归档不会改动未完成任务的事实状态。
      </p>
      <label className="field">
        <span>结项 / 阶段复盘总结（可选，将展示在人生时间轴）</span>
        <textarea
          autoFocus
          rows={5}
          maxLength={20000}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="记录本阶段达成结果、关键收获、未竟遗留或对下一阶段的影响…"
        />
      </label>
      {error && <p className="error-banner">{error}</p>}
    </Dialog>
  );
}
