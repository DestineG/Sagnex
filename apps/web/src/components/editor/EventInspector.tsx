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
import { useQuery } from '@tanstack/react-query';
import { GitBranch, Pin, PinOff, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, commentKindText, eventKindShortText, formatDate, relationKindText } from '../../api';
import { EmojiTextInput } from '../EmojiTextInput';
import { KindSegmented } from '../KindBadge';
import { LabelPicker } from '../LabelPicker';
import { PrioritySegmented } from '../PriorityBadge';

interface EventInspectorProps {
  graph: EventGraph;
  labels: Label[];
  onUpdate: (value: UpdateEventInput) => void;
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
  onToggleEventFocus,
  onCreateEventComment,
  onCreateRelation,
  onDeleteRelation,
  focusPending,
  commentPending,
  relationPending
}: EventInspectorProps) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(graph.title);
  const [description, setDescription] = useState(graph.description);
  const [summary, setSummary] = useState(graph.summary ?? '');
  const [commentText, setCommentText] = useState('');
  const [commentKind, setCommentKind] = useState<CommentKind>('decision');
  const [addingRelation, setAddingRelation] = useState(false);
  const [relKind, setRelKind] = useState<EventRelationKind>('follows');
  const [relTargetEventId, setRelTargetEventId] = useState('');
  const [relTargetTaskId, setRelTargetTaskId] = useState('');

  const { data: allEventsResponse } = useQuery({
    queryKey: ['events', 'relation-targets'],
    queryFn: () => api.listEvents({ limit: 100 }),
    enabled: addingRelation
  });
  const { data: targetEventDetail } = useQuery({
    queryKey: ['event', relTargetEventId],
    queryFn: () => api.getEvent(relTargetEventId),
    enabled: addingRelation && relKind === 'contributes_to' && Boolean(relTargetEventId)
  });

  useEffect(() => {
    const normalizedSummary = summary.trim() ? summary : null;
    const originalSummary = graph.summary ?? null;
    if (
      graph.archivedAt ||
      !title.trim() ||
      (title === graph.title && description === graph.description && normalizedSummary === originalSummary)
    ) {
      return;
    }
    const timer = window.setTimeout(
      () => onUpdate({
        title: title.trim(),
        description,
        summary: normalizedSummary,
        expectedRevision: graph.revision
      }),
      600
    );
    return () => window.clearTimeout(timer);
  }, [description, graph.archivedAt, graph.description, graph.revision, graph.summary, graph.title, onUpdate, summary, title]);

  const readOnly = Boolean(graph.archivedAt);
  const selectedLabels = graph.labels.map((label) => label.id);
  const completed = graph.taskCounts.completed;
  const total = graph.taskCounts.total;
  const pending = total - completed;
  const candidateEvents = (allEventsResponse?.events ?? []).filter((ev) => ev.id !== graph.id);
  const targetTasks = (targetEventDetail?.tasks ?? []).filter((t) => t.archivedAt == null);

  function submitRelation() {
    if (!relTargetEventId) return;
    const input: SetRelationInput = relKind === 'contributes_to' && relTargetTaskId
      ? { sourceEventId: graph.id, kind: 'contributes_to', targetTaskId: relTargetTaskId }
      : { sourceEventId: graph.id, kind: relKind, targetEventId: relTargetEventId };
    onCreateRelation(input, () => {
      setAddingRelation(false);
      setRelTargetEventId('');
      setRelTargetTaskId('');
    });
  }

  return (
    <div className="inspector-content">
      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">事件概览</p>
          {!readOnly && (
            <button
              type="button"
              className={graph.isEventFocused ? 'button small active' : 'button small'}
              disabled={focusPending}
              onClick={onToggleEventFocus}
            >
              {graph.isEventFocused ? <><PinOff />取消整事件关注</> : <><Pin />关注此事件</>}
            </button>
          )}
        </div>
        <label className="field compact">
          <span>标题</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} disabled={readOnly} />
        </label>
        <div className="field compact">
          <span>类型</span>
          <KindSegmented
            compact
            value={graph.kind}
            disabled={readOnly}
            onChange={(kind: EventKind) => onUpdate({ kind, expectedRevision: graph.revision })}
          />
        </div>
        <label className="field compact">
          <span>简介（Before · 立项意图）</span>
          <EmojiTextInput rows={3} value={description} onChange={setDescription} maxLength={2000} disabled={readOnly} />
        </label>
        <label className="field compact">
          <span>复盘总结（After · 阶段结论）</span>
          <textarea
            rows={3}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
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
          onChange={(priority: EventPriority) => onUpdate({ priority, expectedRevision: graph.revision })}
          disabled={readOnly}
        />
      </section>

      <section>
        <p className="inspector-label">标签</p>
        <LabelPicker
          labels={labels}
          selectedIds={selectedLabels}
          onChange={(labelIds) => onUpdate({ labelIds, expectedRevision: graph.revision })}
          disabled={readOnly}
        />
      </section>

      <section>
        <p className="inspector-label">{graph.kind === 'project' ? '战役进度' : '容器统计'}</p>
        {graph.kind === 'project' ? (
          <>
            <strong>{completed} / {total}</strong>
            <span className="progress wide"><i style={{ width: `${total ? (completed / total) * 100 : 0}%` }} /></span>
          </>
        ) : graph.kind === 'collection' ? (
          <strong>待处理 {pending} · 已完成 {completed}</strong>
        ) : (
          <strong>进行中 {graph.taskCounts.inProgress} · 已完成 {completed} · 共 {total}</strong>
        )}
      </section>

      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">关联脉络</p>
          {!readOnly && (
            <button
              type="button"
              className="button small"
              onClick={() => setAddingRelation((open) => !open)}
            >
              <Plus />{addingRelation ? '收起' : '添加关联'}
            </button>
          )}
        </div>

        {addingRelation && !readOnly && (
          <div className="relation-add-box">
            <div className="segmented compact" role="group" aria-label="关联类型">
              <button
                type="button"
                className={relKind === 'follows' ? 'selected' : ''}
                onClick={() => { setRelKind('follows'); setRelTargetTaskId(''); }}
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
            <select
              className="priority-filter-select"
              aria-label="关联目标事件"
              value={relTargetEventId}
              onChange={(e) => { setRelTargetEventId(e.target.value); setRelTargetTaskId(''); }}
            >
              <option value="">选择目标事件…</option>
              {candidateEvents.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  [{eventKindShortText[ev.kind]}] {ev.title}
                </option>
              ))}
            </select>
            {relKind === 'contributes_to' && relTargetEventId && (
              <select
                className="priority-filter-select"
                aria-label="关联目标任务（可选）"
                value={relTargetTaskId}
                onChange={(e) => setRelTargetTaskId(e.target.value)}
              >
                <option value="">关联整个目标事件（不限具体任务）</option>
                {targetTasks.map((t) => (
                  <option key={t.id} value={t.id}>精确指向任务：{t.title}</option>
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
                  : rel.targetEvent?.title ?? '';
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
                onCreateEventComment(commentText.trim(), commentKind, () => setCommentText(''));
              }
            }}
          >
            <div className="comment-kind-picker" role="group" aria-label="事件记录类型">
              {COMMENT_KINDS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={commentKind === option.value ? `kind-pill kind-${option.value} selected` : `kind-pill kind-${option.value}`}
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
