import type { EventGraph, MoveTasksApplyResult, MoveTasksPreviewResult } from '@sagnex/contracts';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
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
  const [targetSearch, setTargetSearch] = useState('');
  const [targetEventId, setTargetEventId] = useState('');
  const [preview, setPreview] = useState<MoveTasksPreviewResult | null>(null);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [retirementReason, setRetirementReason] = useState(DEFAULT_RETIREMENT_REASON);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [error, setError] = useState('');

  const requestSeqRef = useRef(0);
  const activeTargetRef = useRef('');

  const candidatesQuery = useInfiniteQuery({
    queryKey: ['events', 'move-targets', targetSearch.trim()],
    queryFn: ({ pageParam }) => api.listEvents({
      archived: false,
      search: targetSearch.trim() || undefined,
      limit: 50,
      cursor: pageParam
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined
  });

  const targetEvents = (candidatesQuery.data?.pages ?? [])
    .flatMap((page) => page.events)
    .filter((ev, idx, arr) => ev.id !== sourceGraph.id && arr.findIndex((item) => item.id === ev.id) === idx);

  const previewMutation = useMutation({
    mutationFn: async ({ targetId, seq }: { targetId: string; seq: number }) => ({
      result: await api.previewMoveTasks({
        sourceEventId: sourceGraph.id,
        targetEventId: targetId,
        taskIds
      }),
      targetId,
      seq
    }),
    onSuccess: ({ result, targetId, seq }) => {
      if (seq !== requestSeqRef.current || targetId !== activeTargetRef.current) return;
      setPreview(result);
      setConfirmRetire(result.boundaryDependencies.length === 0);
      setIsPreviewLoading(false);
      setError('');
    },
    onError: (cause, variables) => {
      if (variables.seq !== requestSeqRef.current || variables.targetId !== activeTargetRef.current) return;
      setPreview(null);
      setIsPreviewLoading(false);
      setError(cause instanceof Error ? cause.message : '生成迁移预览失败');
    }
  });

  function triggerPreview(nextTargetId: string) {
    const seq = ++requestSeqRef.current;
    activeTargetRef.current = nextTargetId;
    setTargetEventId(nextTargetId);
    setPreview(null);
    setConfirmRetire(false);
    setError('');
    if (nextTargetId) {
      setIsPreviewLoading(true);
      previewMutation.mutate({ targetId: nextTargetId, seq });
    } else {
      setIsPreviewLoading(false);
    }
  }

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!preview || preview.targetEventId !== targetEventId) {
        throw new Error('迁移预览与当前目标事件不一致，请重新预览');
      }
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

  const matchingPreview = preview && preview.targetEventId === targetEventId ? preview : null;
  const hasBoundary = (matchingPreview?.boundaryDependencies.length ?? 0) > 0;
  const canSubmit = Boolean(
    matchingPreview &&
    !isPreviewLoading &&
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
        <span>筛选目标事件（服务端搜索）</span>
        <input
          value={targetSearch}
          onChange={(e) => setTargetSearch(e.target.value)}
          placeholder="输入关键词缩小目标事件范围…"
          aria-label="搜索目标事件"
        />
      </label>

      {candidatesQuery.error && (
        <div className="error-banner inline-retry-banner">
          <span>加载目标事件失败：{candidatesQuery.error instanceof Error ? candidatesQuery.error.message : '请重试'}</span>
          <button type="button" className="button small" onClick={() => void candidatesQuery.refetch()}>重试</button>
        </div>
      )}

      <label className="field">
        <span>目标事件</span>
        <select
          className="priority-filter-select"
          aria-label="选择目标事件"
          value={targetEventId}
          disabled={candidatesQuery.isLoading || applyMutation.isPending}
          onChange={(e) => triggerPreview(e.target.value)}
        >
          <option value="">{candidatesQuery.isLoading ? '正在加载事件列表...' : '请选择目标事件'}</option>
          {targetEvents.map((ev) => (
            <option key={ev.id} value={ev.id}>
              [{eventKindShortText[ev.kind]}] {ev.title}
            </option>
          ))}
        </select>
        {candidatesQuery.hasNextPage && (
          <button
            type="button"
            className="button small"
            disabled={candidatesQuery.isFetchingNextPage}
            onClick={() => void candidatesQuery.fetchNextPage()}
          >
            {candidatesQuery.isFetchingNextPage ? '加载中...' : '加载更多目标事件'}
          </button>
        )}
      </label>

      {isPreviewLoading && <p className="muted">正在计算迁移预览与依赖影响...</p>}

      {matchingPreview && (
        <div className="move-preview-box">
          <div className="move-preview-stats">
            <span><CheckCircle2 className="task-dot completed" /> 迁入任务 <strong>{matchingPreview.tasks.length}</strong> 项</span>
            <span>保留内部依赖 <strong>{matchingPreview.retainedDependencies.length}</strong> 条</span>
            <span>跨事件边界依赖 <strong>{matchingPreview.boundaryDependencies.length}</strong> 条</span>
            <button
              type="button"
              className="button small"
              onClick={() => triggerPreview(targetEventId)}
              disabled={isPreviewLoading}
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
                {matchingPreview.boundaryDependencies.map((entry) => (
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
                <span>我确认将上述 {matchingPreview.boundaryDependencies.length} 条边界依赖标记为退役留痕</span>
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
