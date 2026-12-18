import { isSavingField, submitInspectorDraft, useInspectorDraft } from './useInspectorDraft';
import type {
  CommentKind,
  EventGraph,
  EventKind,
  EventPriority,
  EventRelationKind,
  Label,
  SetRelationInput,
  UpdateEventInput
} from '@sagnex/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { GitBranch, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api, commentKindText, eventKindShortText, formatDate, relationKindText } from '../../api';
import { EmojiTextInput } from '../EmojiTextInput';
import { KindSegmented } from '../KindBadge';
import { LabelPicker } from '../LabelPicker';
import { PrioritySegmented } from '../PriorityBadge';

interface EventDraft {
  title?: string;
  description?: string;
  summary?: string;
  baseRevision: number;
}

interface EventInspectorProps {
  graph: EventGraph;
  labels: Label[];
  onUpdate: (value: UpdateEventInput) => Promise<unknown>;
  onToggleEventFocus: () => void;
  onCreateEventComment: (content: string, kind: CommentKind, onSuccess: () => void) => void;
  onCreateRelation: (input: SetRelationInput, onSuccess: () => void) => void;
  onDeleteRelation: (relationId: string) => void;
  focusPending: boolean;
  commentPending: boolean;
  relationPending: boolean;
}

const COMMENT_KINDS: ReadonlyArray<{ value: CommentKind; label: string }> = [
  { value: 'note', label: commentKindText.note },
  { value: 'decision', label: commentKindText.decision },
  { value: 'milestone', label: commentKindText.milestone }
];

export function EventInspector({
  graph,
  labels,
  onUpdate,

  onCreateEventComment,
  onCreateRelation,
  onDeleteRelation,

  commentPending,
  relationPending
}: EventInspectorProps) {
  const navigate = useNavigate();
  const draftKey = 'sagnex:Event:' + graph.id;
  const [draft, setDraft] = useInspectorDraft<EventDraft | null>(draftKey, null);
  const [conflictMessage, setConflictMessage] = useState('');
  const [commentText, setCommentText] = useInspectorDraft(draftKey + ':comment', '');
  const [commentKind, setCommentKind] = useInspectorDraft<CommentKind>(draftKey + ':kind', 'decision');
  const [addingRelation, setAddingRelation] = useState(false);
  const [relKind, setRelKind] = useState<EventRelationKind>('follows');
  const [relSearch, setRelSearch] = useState('');
  const [relTargetEventId, setRelTargetEventId] = useState('');
  const [relTargetTaskId, setRelTargetTaskId] = useState('');
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  const relationEventsQuery = useInfiniteQuery({
    queryKey: ['events', 'relation-targets', relSearch.trim()],
    queryFn: ({ pageParam }) =>
      api.listEvents({
        search: relSearch.trim() || undefined,
        limit: 50,
        cursor: pageParam
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    enabled: addingRelation
  });

  const { data: targetEventDetail } = useQuery({
    queryKey: ['event', relTargetEventId],
    queryFn: () => api.getEvent(relTargetEventId),
    enabled: addingRelation && relKind === 'contributes_to' && Boolean(relTargetEventId)
  });

  const readOnly = Boolean(graph.archivedAt);
  const serverSummary = graph.summary ?? '';
  const title = draft?.title ?? graph.title;
  const description = draft?.description ?? graph.description;
  const summary = draft?.summary ?? serverSummary;

  const hasDirtyTitle =
    draft?.title !== undefined && (draft.title !== graph.title || draft.baseRevision > graph.revision);
  const hasDirtyDescription =
    draft?.description !== undefined &&
    (draft.description !== graph.description || draft.baseRevision > graph.revision);
  const hasDirtySummary =
    draft?.summary !== undefined && (draft.summary !== serverSummary || draft.baseRevision > graph.revision);
  const hasDirtyFields = hasDirtyTitle || hasDirtyDescription || hasDirtySummary;

  function patchDraft(patch: Partial<Pick<EventDraft, 'title' | 'description' | 'summary'>>) {
    setConflictMessage('');
    setDraft((current) => {
      const next: EventDraft = {
        baseRevision: current?.baseRevision ?? graph.revision,
        ...current,
        ...patch
      };
      if (next.title === graph.title && !isSavingField(draftKey, 'title') && next.baseRevision <= graph.revision)
        delete next.title;
      if (
        next.description === graph.description &&
        !isSavingField(draftKey, 'description') &&
        next.baseRevision <= graph.revision
      )
        delete next.description;
      if (next.summary === serverSummary && !isSavingField(draftKey, 'summary') && next.baseRevision <= graph.revision)
        delete next.summary;
      if (next.title === undefined && next.description === undefined && next.summary === undefined) return null;
      return next;
    });
  }

  useEffect(() => {
    if (readOnly || !draft || !hasDirtyFields || conflictMessage) return;
    if (draft.title !== undefined && !draft.title.trim()) return;
    const payload: UpdateEventInput = { expectedRevision: draft.baseRevision };
    if (hasDirtyTitle && draft.title !== undefined) payload.title = draft.title.trim();
    if (hasDirtyDescription && draft.description !== undefined) payload.description = draft.description;
    if (hasDirtySummary && draft.summary !== undefined) payload.summary = draft.summary.trim() ? draft.summary : null;

    const snapshot = { ...draft };
    const timer = window.setTimeout(() => {
      submitInspectorDraft(
        draftKey,
        snapshot,
        () => onUpdateRef.current(payload),
        setDraft,
        () => setConflictMessage(''),
        (cause) => {
          if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
            setConflictMessage('检测到外部更新（版本冲突），已停止自动覆盖本地草稿。');
          }
        }
      );
    }, 600);
    return () => window.clearTimeout(timer);
  }, [
    conflictMessage,
    draft,
    draftKey,
    hasDirtyDescription,
    hasDirtyFields,
    hasDirtySummary,
    hasDirtyTitle,
    readOnly,
    setDraft
  ]);

  function submitImmediateUpdate(payload: UpdateEventInput) {
    void onUpdateRef.current(payload).catch((cause) => {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        setConflictMessage('检测到外部更新（版本冲突），已自动刷新最新版本，请重新操作。');
      }
    });
  }

  function forceOverwriteLatest() {
    if (!draft) return;
    const payload: UpdateEventInput = { expectedRevision: graph.revision };
    if (draft.title !== undefined && draft.title.trim()) payload.title = draft.title.trim();
    if (draft.description !== undefined) payload.description = draft.description;
    if (draft.summary !== undefined) payload.summary = draft.summary.trim() ? draft.summary : null;
    submitInspectorDraft(
      draftKey,
      draft,
      () => onUpdateRef.current(payload),
      setDraft,
      () => setConflictMessage(''),
      (cause) => {
        if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
          setConflictMessage('服务端又有新变更，请重试覆盖或放弃本地修改。');
        }
      }
    );
  }

  const selectedLabels = graph.labels.map((label) => label.id);
  const completed = graph.taskCounts.completed;
  const total = graph.taskCounts.total;
  const pending = total - completed;
  const candidateEvents = (relationEventsQuery.data?.pages ?? [])
    .flatMap((page) => page.events)
    .filter((ev, idx, arr) => ev.id !== graph.id && arr.findIndex((item) => item.id === ev.id) === idx);
  const targetTasks = (targetEventDetail?.tasks ?? []).filter((t) => t.archivedAt == null);

  function submitRelation() {
    if (!relTargetEventId) return;
    const input: SetRelationInput =
      relKind === 'contributes_to' && relTargetTaskId
        ? { sourceEventId: graph.id, kind: 'contributes_to', targetTaskId: relTargetTaskId }
        : { sourceEventId: graph.id, kind: relKind, targetEventId: relTargetEventId };
    onCreateRelation(input, () => {
      setAddingRelation(false);
      setRelSearch('');
      setRelTargetEventId('');
      setRelTargetTaskId('');
    });
  }

  return (
    <div className="inspector-content">
      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">事件概览</p>
        </div>
        {conflictMessage && (
          <div className="error-banner conflict-banner" role="alert">
            <p>{conflictMessage}</p>
            <div className="conflict-actions">
              <button
                type="button"
                className="button small"
                onClick={() => {
                  setDraft(null);
                  setConflictMessage('');
                }}
              >
                放弃本地修改
              </button>
              <button type="button" className="button small primary" onClick={forceOverwriteLatest}>
                以本地草稿覆盖最新
              </button>
            </div>
          </div>
        )}
        <label className="field compact">
          <span>标题</span>
          <input value={title} onChange={(event) => patchDraft({ title: event.target.value })} disabled={readOnly} />
        </label>
        <div className="field compact">
          <span>类型</span>
          <KindSegmented
            compact
            value={graph.kind}
            disabled={readOnly}
            onChange={(kind: EventKind) => submitImmediateUpdate({ kind, expectedRevision: graph.revision })}
          />
        </div>
        <label className="field compact">
          <span>简介（Before · 立项意图）</span>
          <EmojiTextInput
            rows={3}
            value={description}
            onChange={(val) => patchDraft({ description: val })}
            maxLength={2000}
            disabled={readOnly}
          />
        </label>
        <label className="field compact">
          <span>复盘总结（After · 阶段结论）</span>
          <textarea
            rows={3}
            value={summary}
            onChange={(event) => patchDraft({ summary: event.target.value })}
            maxLength={20000}
            disabled={readOnly}
            placeholder="阶段结项或复盘结论，将呈现在人生时间轴"
          />
        </label>
      </section>

      <section>
        <p className="inspector-label">优先级</p>
        <PrioritySegmented
          value={graph.priority}
          onChange={(priority: EventPriority) => submitImmediateUpdate({ priority, expectedRevision: graph.revision })}
          disabled={readOnly}
        />
      </section>

      <section>
        <p className="inspector-label">标签</p>
        <LabelPicker
          labels={labels}
          selectedIds={selectedLabels}
          onChange={(labelIds) => submitImmediateUpdate({ labelIds, expectedRevision: graph.revision })}
          disabled={readOnly}
        />
      </section>

      <section>
        <p className="inspector-label">{graph.kind === 'project' ? '战役进度' : '容器统计'}</p>
        {graph.kind === 'project' ? (
          <>
            <strong>
              {completed} / {total}
            </strong>
            <span className="progress wide">
              <i style={{ width: `${total ? (completed / total) * 100 : 0}%` }} />
            </span>
          </>
        ) : graph.kind === 'collection' ? (
          <strong>
            待处理 {pending} · 已完成 {completed}
          </strong>
        ) : (
          <strong>
            进行中 {graph.taskCounts.inProgress} · 已完成 {completed} · 共 {total}
          </strong>
        )}
      </section>

      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">关联脉络</p>
          {!readOnly && (
            <button type="button" className="button small" onClick={() => setAddingRelation((open) => !open)}>
              <Plus />
              {addingRelation ? '收起' : '添加关联'}
            </button>
          )}
        </div>

        {addingRelation && !readOnly && (
          <div className="relation-add-box">
            <div className="segmented compact" role="group" aria-label="关联类型">
              <button
                type="button"
                className={relKind === 'follows' ? 'selected' : ''}
                onClick={() => {
                  setRelKind('follows');
                  setRelTargetTaskId('');
                }}
              >
                演进自 (follows)
              </button>
              <button
                type="button"
                className={relKind === 'contributes_to' ? 'selected' : ''}
                onClick={() => setRelKind('contributes_to')}
              >
                反哺 (contributes)
              </button>
            </div>
            <input
              value={relSearch}
              onChange={(e) => setRelSearch(e.target.value)}
              placeholder="搜索目标事件…"
              aria-label="搜索关联目标事件"
            />
            {relationEventsQuery.error && <p className="field-error">加载目标事件失败，请稍后重试</p>}
            <select
              className="priority-filter-select"
              aria-label="关联目标事件"
              value={relTargetEventId}
              onChange={(e) => {
                setRelTargetEventId(e.target.value);
                setRelTargetTaskId('');
              }}
            >
              <option value="">选择目标事件…</option>
              {candidateEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  [{eventKindShortText[ev.kind]}] {ev.title}
                </option>
              ))}
            </select>
            {relationEventsQuery.hasNextPage && (
              <button
                type="button"
                className="button small"
                disabled={relationEventsQuery.isFetchingNextPage}
                onClick={() => void relationEventsQuery.fetchNextPage()}
              >
                {relationEventsQuery.isFetchingNextPage ? '加载中...' : '加载更多事件'}
              </button>
            )}
            {relKind === 'contributes_to' && relTargetEventId && (
              <select
                className="priority-filter-select"
                aria-label="关联目标任务（可选）"
                value={relTargetTaskId}
                onChange={(e) => setRelTargetTaskId(e.target.value)}
              >
                <option value="">关联整个目标事件（不限具体任务）</option>
                {targetTasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    精确指向任务：{t.title}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="button small primary"
              disabled={!relTargetEventId || relationPending}
              onClick={submitRelation}
            >
              建立关联
            </button>
          </div>
        )}

        {graph.relations.length === 0 ? (
          <p className="muted">暂无关联脉络</p>
        ) : (
          <div className="relation-list">
            {graph.relations.map((rel) => {
              const isIncoming = rel.direction === 'incoming' || rel.sourceEventId !== graph.id;
              const targetHref = isIncoming
                ? `/events/${rel.sourceEventId}`
                : rel.targetTask
                  ? `/events/${rel.targetTask.eventId}?task=${rel.targetTask.id}`
                  : rel.targetEvent
                    ? `/events/${rel.targetEvent.id}`
                    : '/memory';
              const targetText = isIncoming
                ? `${rel.sourceEventTitle} → 本事件`
                : rel.targetTask
                  ? `${rel.targetTask.eventTitle} · ${rel.targetTask.title}`
                  : (rel.targetEvent?.title ?? '');
              return (
                <div key={rel.id} className="relation-row">
                  <button type="button" className="relation-link" onClick={() => navigate(targetHref)}>
                    <GitBranch />
                    <span>
                      <em>{isIncoming ? `被${relationKindText[rel.kind]}` : relationKindText[rel.kind]}</em>
                      <strong>{targetText}</strong>
                    </span>
                  </button>
                  {!readOnly && !isIncoming && (
                    <button
                      type="button"
                      className="icon-button danger"
                      aria-label={`移除关联：${targetText}`}
                      disabled={relationPending}
                      onClick={() => onDeleteRelation(rel.id)}
                    >
                      <Trash2 />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <p className="inspector-label">事件级记录（决策 / 里程碑）</p>
        {!readOnly && (
          <form
            className="comment-compose"
            onSubmit={(event) => {
              event.preventDefault();
              if (commentText.trim()) {
                onCreateEventComment(commentText.trim(), commentKind, () =>
                  setCommentText((current) => (current === commentText ? '' : current))
                );
              }
            }}
          >
            <div className="comment-kind-picker" role="group" aria-label="事件记录类型">
              {COMMENT_KINDS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={
                    commentKind === option.value
                      ? `kind-pill kind-${option.value} selected`
                      : `kind-pill kind-${option.value}`
                  }
                  aria-pressed={commentKind === option.value}
                  onClick={() => setCommentKind(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <EmojiTextInput
              aria-label="事件级记录"
              rows={2}
              maxLength={4000}
              value={commentText}
              onChange={setCommentText}
              placeholder="记录方向决策、阶段里程碑或重要备注"
              trailing={
                <button
                  className="icon-button primary-icon"
                  type="submit"
                  disabled={!commentText.trim() || commentPending}
                  aria-label="提交事件记录"
                  data-tooltip="提交记录"
                >
                  <Send />
                </button>
              }
            />
          </form>
        )}
        {graph.eventComments.length > 0 ? (
          <div className="comment-list">
            {graph.eventComments.map((item) => (
              <article key={item.id} className={`comment-kind-${item.kind}`}>
                <header className="comment-item-head">
                  <span className={`comment-kind-tag kind-${item.kind}`}>{commentKindText[item.kind]}</span>
                  <time>{formatDate(item.createdAt)}</time>
                </header>
                <p>{item.content}</p>
              </article>
            ))}
          </div>
        ) : (
          <p className="muted">暂无事件级记录</p>
        )}
      </section>
    </div>
  );
}
