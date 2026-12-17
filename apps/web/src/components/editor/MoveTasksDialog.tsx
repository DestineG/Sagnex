import type { EventGraph, MoveTasksApplyResult, MoveTasksPreviewResult } from '@sagnex/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, api, eventKindShortText } from '../../api';
import { Dialog } from '../Dialog';

interface MoveTasksDialogProps {
  sourceGraph: EventGraph;
  taskIds: string[];
  onClose: () => void;
  onMoved: (result: MoveTasksApplyResult, targetEventId: string) => Promise<void>;
}

const DEFAULT_RETIREMENT_REASON = '跨事件无损迁移，边界依赖退役留痕';

export function MoveTasksDialog({ sourceGraph, taskIds, onClose, onMoved }: MoveTasksDialogProps) {
  const [targetEventId, setTargetEventId] = useState('');
  const [preview, setPreview] = useState<MoveTasksPreviewResult | null>(null);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [retirementReason, setRetirementReason] = useState(DEFAULT_RETIREMENT_REASON);
  const [error, setError] = useState('');

  const { data: candidatesResponse, isLoading: loadingTargets } = useQuery({
    queryKey: ['events', 'move-targets'],
    queryFn: () => api.listEvents({ archived: false, limit: 100 })
  });

  const targetEvents = (candidatesResponse?.events ?? []).filter((ev) => ev.id !== sourceGraph.id);

  const previewMutation = useMutation({
    mutationFn: (targetId: string) => api.previewMoveTasks({
      sourceEventId: sourceGraph.id,
      targetEventId: targetId,
      taskIds
    }),
    onSuccess: (result) => {
      setPreview(result);
      setConfirmRetire(result.boundaryDependencies.length === 0);
      setError('');
    },
    onError: (cause) => {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : '生成迁移预览失败');
    }
  });

  function handleSelectTarget(nextTargetId: string) {
    setTargetEventId(nextTargetId);
    setPreview(null);
    setConfirmRetire(false);
    setError('');
    if (nextTargetId) {
      previewMutation.mutate(nextTargetId);
    }
  }

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error('请先选择目标事件并生成迁移预览');
      const retireDependencyIds = preview.boundaryDependencies.map((b) => b.dependency.id);
      return api.applyMoveTasks({
        sourceEventId: preview.sourceEventId,
        targetEventId: preview.targetEventId,
        taskIds: preview.tasks.map((t) => t.id),
        planHash: preview.planHash,
        expectedSourceRevision: preview.sourceRevision,
        expectedTargetRevision: preview.targetRevision,
        retireDependencyIds,
        ...(retireDependencyIds.length > 0 ? { retirementReason: retirementReason.trim() || DEFAULT_RETIREMENT_REASON } : {})
      });
    },
    onSuccess: async (result) => {
      await onMoved(result, targetEventId);
    },
    onError: (cause) => {
      if (cause instanceof ApiError && (cause.code === 'PLAN_HASH_MISMATCH' || cause.code === 'REVISION_CONFLICT')) {
        setError(`${cause.message}（事件结构或布局已变更，请点击“重新预览”后再确认）`);
      } else {
        setError(cause instanceof Error ? cause.message : '执行迁移失败');
      }
    }
  });

  const hasBoundary = (preview?.boundaryDependencies.length ?? 0) > 0;
  const canSubmit = Boolean(
    preview &&
    !previewMutation.isPending &&
    (!hasBoundary || (confirmRetire && retirementReason.trim().length > 0))
  );

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setError('');
    applyMutation.mutate();
  }

  return (
    <Dialog
      title={`无损迁移任务（${taskIds.length} 项）`}
      onClose={onClose}
      onSubmit={handleSubmit}
      submitLabel="确认迁移"
      submitDisabled={!canSubmit}
      busy={applyMutation.isPending}
    >
      <p className="muted">
        迁出后将完整保留任务原 UUID、评论流、状态变更历史与选中集合内部依赖，并在目标事件记录来源轨迹。
      </p>

      <label className="field">
        <span>目标事件</span>
        <select
          className="priority-filter-select"
          aria-label="选择目标事件"
          value={targetEventId}
          disabled={loadingTargets || applyMutation.isPending}
          onChange={(e) => handleSelectTarget(e.target.value)}
        >
          <option value="">{loadingTargets ? '正在加载事件列表...' : '请选择目标事件'}</option>
          {targetEvents.map((ev) => (
            <option key={ev.id} value={ev.id}>
              [{eventKindShortText[ev.kind]}] {ev.title}
            </option>
          ))}
        </select>
      </label>

      {previewMutation.isPending && <p className="muted">正在计算迁移预览与依赖影响...</p>}

      {preview && (
        <div className="move-preview-box">
          <div className="move-preview-stats">
            <span><CheckCircle2 className="task-dot completed" /> 迁入任务 <strong>{preview.tasks.length}</strong> 项</span>
            <span>保留内部依赖 <strong>{preview.retainedDependencies.length}</strong> 条</span>
            <span>跨事件边界依赖 <strong>{preview.boundaryDependencies.length}</strong> 条</span>
            <button
              type="button"
              className="button small"
              onClick={() => previewMutation.mutate(targetEventId)}
              disabled={previewMutation.isPending}
            >
              <RefreshCw />重新预览
            </button>
          </div>

          {hasBoundary && (
            <div className="move-boundary-warning">
              <header>
                <AlertTriangle />
                <strong>以下边界依赖无法跨事件保持活跃，迁移后将软退役留痕：</strong>
              </header>
              <ul>
                {preview.boundaryDependencies.map((entry) => (
                  <li key={entry.dependency.id}>
                    <span>{entry.sourceTask.title}</span>
                    <ArrowRight />
                    <span>{entry.targetTask.title}</span>
                  </li>
                ))}
              </ul>
              <label className="move-confirm-check">
                <input
                  type="checkbox"
                  checked={confirmRetire}
                  onChange={(e) => setConfirmRetire(e.target.checked)}
                />
                <span>我确认将上述 {preview.boundaryDependencies.length} 条边界依赖标记为退役留痕</span>
              </label>
              <label className="field compact">
                <span>退役原因</span>
                <input
                  value={retirementReason}
                  onChange={(e) => setRetirementReason(e.target.value)}
                  maxLength={1000}
                  placeholder="说明边界依赖退役原因"
                />
              </label>
            </div>
          )}
        </div>
      )}

      {error && <p className="error-banner">{error}</p>}
    </Dialog>
  );
}
