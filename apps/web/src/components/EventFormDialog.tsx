import type { CreateEventInput, EventKind, EventPriority, Label } from '@sagnex/contracts';
import { useState, type FormEvent } from 'react';
import { Dialog } from './Dialog';
import { EmojiTextInput } from './EmojiTextInput';
import { KindSegmented } from './KindBadge';
import { LabelPicker } from './LabelPicker';
import { PrioritySegmented } from './PriorityBadge';

interface EventFormDialogProps {
  labels: Label[];
  defaultKind?: EventKind;
  onClose: () => void;
  onCreate: (input: CreateEventInput) => Promise<void>;
  onCreateLabel?: (name: string) => Promise<Label>;
}

export function EventFormDialog({ labels, defaultKind = 'project', onClose, onCreate, onCreateLabel }: EventFormDialogProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<EventKind>(defaultKind);
  const [priority, setPriority] = useState<EventPriority>('medium');
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onCreate({ title: title.trim(), description: description.trim(), kind, priority, labelIds });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '创建失败');
      setBusy(false);
    }
  }

  return <Dialog title="新建事件" onClose={onClose} onSubmit={submit} submitLabel="创建并规划" busy={busy}>
    <label className="field"><span>标题</span><input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="要完成什么？" /></label>
    <div className="field"><span>类型</span><KindSegmented value={kind} onChange={setKind} /></div>
    <label className="field"><span>简介</span><EmojiTextInput value={description} onChange={setDescription} maxLength={2000} rows={3} placeholder="补充立项意图或验收标准" /></label>
    <div className="field"><span>优先级</span><PrioritySegmented value={priority} onChange={setPriority} /></div>
    <div className="field"><span>标签</span><LabelPicker labels={labels} selectedIds={labelIds} onChange={setLabelIds} onCreate={onCreateLabel} /></div>
    {error && <p className="error-banner">{error}</p>}
  </Dialog>;
}
