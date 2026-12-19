import { addCalendarDays, shanghaiDate } from '@sagnex/core';
import { dueDateSchema } from '@sagnex/contracts';
import { isSavingField, submitInspectorDraft, useInspectorDraft } from './useInspectorDraft';
import type { Comment, CommentKind, EventGraph, StateChange, Task, TaskNodeKind, TaskStatus } from '@sagnex/contracts';
import { Archive, ArchiveRestore, Bookmark, Check, MoveRight, Pause, Pin, PinOff, Play, Send, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, commentKindText, formatDate, taskStatusText } from '../../api';
import { EmojiTextInput } from '../EmojiTextInput';

interface TaskDraft {
  dueDate?: string | null;
  title?: string;
  description?: string;
  baseRevision: number;
}

interface TaskInspectorProps {
  graph: EventGraph;
  task: Task;
  isTaskFocused: boolean;
  history: StateChange[];
  comments: Comment[];
  autoFocusComment?: boolean;
  onUpdate: (value: {
    title?: string;
    description?: string;
    dueDate?: string | null;
    nodeKind?: TaskNodeKind;
    expectedRevision?: number;
    expectedEventRevision?: number;
  }) => Promise<unknown>;
  onTransition: (status: TaskStatus, comment: string, onSuccess: () => void) => void;
  onToggleTaskFocus: () => void;
  onCreateComment: (content: string, kind: CommentKind, onSuccess: () => void) => void;
  onClose?: () => void;
  onDisconnect?: (id: string) => void;
  onSelectTask: (id: string) => void;
  onArchiveTask: (archived: boolean) => void;
  onOpenMoveSingle: () => void;
  transitionPending: boolean;
  focusPending: boolean;
  commentPending: boolean;
  archivePending: boolean;
}

const COMMENT_KINDS: ReadonlyArray<{ value: CommentKind; label: string }> = [
  { value: 'note', label: commentKindText.note },
  { value: 'decision', label: commentKindText.decision },
  { value: 'milestone', label: commentKindText.milestone }
];

export function TaskInspector({
  graph,
  task,
  isTaskFocused,
  history,
  comments,
  autoFocusComment,
  onUpdate,
  onTransition,
  onToggleTaskFocus,
  onCreateComment,
  onClose,
  onDisconnect,
  onSelectTask,
  onArchiveTask,
  onOpenMoveSingle,
  transitionPending,
  focusPending,
  commentPending,
  archivePending
}: TaskInspectorProps) {
  const draftKey = 'sagnex:Task:' + task.id;
  const [draft, setDraft] = useInspectorDraft<TaskDraft | null>(draftKey, null);
  const [conflictMessage, setConflictMessage] = useInspectorDraft(draftKey + ':conflict', '');
  const [editingDate, setEditingDate] = useState(false);
  const [statusComment, setStatusComment] = useInspectorDraft(draftKey + ':status', '');
  const [comment, setComment] = useInspectorDraft(draftKey + ':comment', '');
  const [commentKind, setCommentKind] = useInspectorDraft<CommentKind>(draftKey + ':kind', 'note');
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  const readOnly = Boolean(graph.archivedAt || task.archivedAt);
  const dueDate = !readOnly && draft?.dueDate !== undefined ? draft.dueDate : task.dueDate;
  function selectDate(value: string | null) {
    setEditingDate(false);
    patchDraft({ dueDate: value });
  }
  const title = draft?.title ?? task.title;
  const description = draft?.description ?? task.description;

  const hasDirtyTitle =
    draft?.title !== undefined && (draft.title !== task.title || draft.baseRevision > task.revision);
  const hasDirtyDescription =
    draft?.description !== undefined && (draft.description !== task.description || draft.baseRevision > task.revision);
  const hasDirtyFields = hasDirtyTitle || hasDirtyDescription;

  function patchDraft(patch: Partial<Pick<TaskDraft, 'title' | 'description' | 'dueDate'>>) {
    setDraft((current) => {
      const next: TaskDraft = {
        baseRevision: current?.baseRevision ?? task.revision,
        ...current,
        ...patch
      };
      if (next.title === task.title && !isSavingField(draftKey, 'title') && next.baseRevision <= task.revision)
        delete next.title;
      if (
        next.description === task.description &&
        !isSavingField(draftKey, 'description') &&
        next.baseRevision <= task.revision
      )
        delete next.description;
      if (next.dueDate === (task.dueDate ?? null) && !isSavingField(draftKey, 'dueDate') && next.baseRevision <= task.revision)
        delete next.dueDate;
      if (next.title === undefined && next.description === undefined && next.dueDate === undefined) return null;
      return next;
    });
  }

  useEffect(() => {
    if (readOnly || !draft || conflictMessage) return;
    // A date change is immediate. Leave text fields in the debounced queue.
    if (draft.dueDate !== undefined && task.nodeKind !== 'head') {
      const { baseRevision, dueDate } = draft;
      // A reload can interrupt the response after the server has accepted the date.
      if (dueDate === (task.dueDate ?? null) && baseRevision <= task.revision && !isSavingField(draftKey, 'dueDate')) {
        setDraft(current => {
          if (!current || current.dueDate !== dueDate) return current;
          const next = { ...current };
          delete next.dueDate;
          return next.title === undefined && next.description === undefined ? null : next;
        });
        return;
      }
      submitInspectorDraft<TaskDraft>(draftKey, { baseRevision, dueDate },
        () => onUpdateRef.current({ dueDate, expectedRevision: baseRevision }),
        setDraft, () => setConflictMessage(''), cause => {
          if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT')
            setConflictMessage('检测到外部更新（版本冲突），已停止自动覆盖本地草稿。');
        });
      return;
    }
    if (!hasDirtyFields) return;
    if (draft.title !== undefined && !draft.title.trim()) return;
    const payload: { title?: string; description?: string; dueDate?: string | null; expectedRevision: number } = {
      expectedRevision: draft.baseRevision
    };
    if (hasDirtyTitle && draft.title !== undefined) payload.title = draft.title.trim();
    if (hasDirtyDescription && draft.description !== undefined) payload.description = draft.description;

    const snapshot: TaskDraft = { ...draft };
    delete snapshot.dueDate;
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
  }, [conflictMessage, draft, draftKey, hasDirtyDescription, hasDirtyFields, hasDirtyTitle, readOnly, setDraft, setConflictMessage, task.nodeKind, task.revision, task.dueDate]);

  function forceOverwriteLatest() {
    if (!draft) return;
    const payload: { title?: string; description?: string; dueDate?: string | null; expectedRevision: number } = {
      expectedRevision: task.revision
    };
    if (draft.title !== undefined && draft.title.trim()) payload.title = draft.title.trim();
    if (draft.dueDate !== undefined && task.nodeKind !== 'head') payload.dueDate = draft.dueDate;
    if (draft.description !== undefined) payload.description = draft.description;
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

  const outgoing = graph.tasks.filter(
    (t) =>
      !t.archivedAt &&
      graph.dependencies.some((e) => !e.retiredAt && e.sourceTaskId === task.id && e.targetTaskId === t.id)
  );
  const incoming = graph.dependencies
    .filter((edge) => edge.retiredAt == null && edge.targetTaskId === task.id)
    .map((edge) => graph.tasks.find((candidate) => candidate.id === edge.sourceTaskId && candidate.archivedAt == null))
    .filter(Boolean) as Task[];
  const incomingTopics = incoming.filter((item) => item.nodeKind === 'head');
  const incomingDeps = incoming.filter((item) => item.nodeKind !== 'head');
  const isHead = task.nodeKind === 'head';
  const headProgress = task.headProgress ?? null;
  const isDerivedHead = isHead && Boolean(headProgress?.isDerived);
  const [kindPending, setKindPending] = useState(false);

  function switchNodeKind(nextKind: TaskNodeKind) {
    if (readOnly || kindPending || (task.nodeKind ?? 'task') === nextKind) return;
    setKindPending(true);
    void onUpdateRef
      .current({
        nodeKind: nextKind,
        expectedRevision: task.revision,
        expectedEventRevision: graph.revision
      })
      .finally(() => setKindPending(false));
  }

  const transitionTo = (status: TaskStatus) =>
    onTransition(status, statusComment, () =>
      setStatusComment((current) => (current === statusComment ? '' : current))
    );

  return (
    <div className="inspector-content">
      <section>
        <div className="inspector-section-head task-heading">
          <p className="inspector-label">{isHead ? '头节点信息' : '任务信息'}</p>
          {!readOnly && (
            <button
              type="button"
              className={isTaskFocused ? 'button small active' : 'button small'}
              disabled={focusPending}
              onClick={onToggleTaskFocus}
            >
              {isTaskFocused ? (
                <>
                  <PinOff />
                  取消关注
                </>
              ) : (
                <>
                  <Pin />
                  {isHead ? '关注此专题' : '关注此任务'}
                </>
              )}
            </button>
          )}
          <details className="task-more">
            <summary aria-label="更多任务操作">···</summary>
            {!graph.archivedAt && (
              <section className="task-inspector-footer-actions">
                {!task.archivedAt ? (
                  <>
                    <button type="button" className="button small" onClick={onOpenMoveSingle}>
                      <MoveRight />
                      迁移到其他事件…
                    </button>
                    <button
                      type="button"
                      className="button small danger-text"
                      disabled={archivePending}
                      onClick={() => onArchiveTask(true)}
                    >
                      <Archive />
                      {archivePending ? '归档中...' : '软归档任务'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="button small"
                    disabled={archivePending}
                    onClick={() => onArchiveTask(false)}
                  >
                    <ArchiveRestore />
                    恢复任务
                  </button>
                )}
              </section>
            )}
            {!readOnly && (
              <div className="field compact">
                <span>节点类型</span>
                <div className="segmented compact" role="group" aria-label="切换节点类型">
                  <button
                    type="button"
                    className={!isHead ? 'selected' : ''}
                    disabled={kindPending}
                    onClick={() => switchNodeKind('task')}
                  >
                    普通任务
                  </button>
                  <button
                    type="button"
                    className={isHead ? 'selected' : ''}
                    disabled={kindPending || Boolean(dueDate || task.dueDate)}
                    onClick={() => switchNodeKind('head')}
                  >
                    <Bookmark />
                    头节点
                  </button>
                </div>
                {(dueDate || task.dueDate) && <p className="muted">请先清除截止日期，再切换为头节点。</p>}
                {isDerivedHead && (
                  <p className="muted">
                    切回普通任务后，将恢复其原存储状态「{taskStatusText[task.storedStatus ?? 'not_started']}
                    」，且出边恢复为时序门控依赖。
                  </p>
                )}
              </div>
            )}
          </details>
          {onClose && (
            <button type="button" className="icon-button drawer-close" aria-label="收起详情" onClick={onClose}>
              <X />
            </button>
          )}
        </div>
        {task.archivedAt && <p className="module-notice error">该任务已软归档，恢复后可继续推进或编辑。</p>}
        {!readOnly && conflictMessage && (
          <div className="error-banner conflict-banner" role="alert">
            <p>{conflictMessage}</p>
            {!isHead && draft?.dueDate !== undefined && (
              <p>截止日期：本地{draft.dueDate ?? '已清除'}，服务端 {task.dueDate ?? '未设置'}。</p>
            )}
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
        <label className="field compact">
          <span>简介</span>
          <textarea
            rows={4}
            value={description}
            onChange={(event) => patchDraft({ description: event.target.value })}
            disabled={readOnly}
          />
        </label>
        {!isHead && (readOnly ? dueDate && <p className="due-field">截止日期 {dueDate}</p> :
          <div className="due-field">
            {editingDate ? <>
              <label className="field compact">
                <span>截止日期</span>
                <input type="date" min="0001-01-01" max="9999-12-31" autoFocus defaultValue={dueDate ?? ''}
                  onChange={event => {
                    const value = event.target.value;
                    if (dueDateSchema.safeParse(value).success) selectDate(value);
                    else if (!value && !event.target.validity.badInput && dueDate) selectDate(null);
                  }} />
              </label>
              <div className="due-actions">
                {([3, 7, 'month'] as const).map((step, index) =>
                  <button type="button" className="due-preset" key={step} onClick={() => selectDate(addCalendarDays(shanghaiDate(), step))}>
                    {['3 天后', '1 周后', '1 个月后'][index]}
                  </button>)}
                <button type="button" onClick={() => setEditingDate(false)}>取消</button>
              </div>
            </> : <button type="button" onClick={() => setEditingDate(true)}>
              {dueDate ? '截止 ' + dueDate + ' · 编辑' : '+ 设置日期'}
            </button>}
            {dueDate && <button type="button" onClick={() => selectDate(null)}>清除</button>}
          </div>)}
        {(
          [
            ['所属主题', incomingTopics, false],
            ['前置任务', incomingDeps, false],
            ['直接后继', outgoing, true]
          ] as const
        ).map(
          ([label, items, forward]) =>
            items.length > 0 && (
              <div className="field compact" key={label}>
                <span>{label}</span>
                <div className="dependency-list">
                  {items.map((item) => {
                    const edge = graph.dependencies.find(
                      (e) =>
                        !e.retiredAt &&
                        e.sourceTaskId === (forward ? task.id : item.id) &&
                        e.targetTaskId === (forward ? item.id : task.id)
                    );
                    return (
                      <span className="dependency-chip" key={item.id}>
                        <button type="button" onClick={() => onSelectTask(item.id)}>
                          {item.title}
                          {item.nodeKind === 'head' && (
                            <i>
                              {item.headProgress?.isDerived
                                ? item.headProgress.completed + '/' + item.headProgress.total
                                : taskStatusText[item.status]}
                            </i>
                          )}
                        </button>
                        {!readOnly && edge && onDisconnect && (
                          <button
                            type="button"
                            aria-label={'断开依赖 ' + item.title}
                            onClick={() => onDisconnect(edge.id)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
            )
        )}
      </section>

      <section>
        <p className="inspector-label">状态</p>
        <strong>
          {isDerivedHead && headProgress?.isStalled
            ? `待续 · ${headProgress.completed}/${headProgress.total}`
            : isDerivedHead && headProgress
              ? `${taskStatusText[task.status]} · ${headProgress.completed}/${headProgress.total}`
              : taskStatusText[task.status]}
        </strong>
        {isDerivedHead && headProgress && (
          <p className="muted">状态由下游 {headProgress.total} 个普通子任务自动推导，无需手动切换。</p>
        )}
        {isHead && !isDerivedHead && <p className="muted">当前无下游子任务，可手动设置默认状态。</p>}
        {!readOnly && !isDerivedHead && (
          <>
            <label className="field compact status-comment">
              <span>本次状态备注（可选）</span>
              <EmojiTextInput rows={2} value={statusComment} onChange={setStatusComment} maxLength={500} />
            </label>
            <div className="task-actions">
              {task.status === 'not_started' && (
                <>
                  <button
                    className="button primary"
                    disabled={transitionPending}
                    onClick={() => transitionTo('in_progress')}
                  >
                    <Play />
                    开始
                  </button>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('completed')}>
                    <Check />
                    直接完成
                  </button>
                </>
              )}
              {task.status === 'in_progress' && (
                <>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('paused')}>
                    <Pause />
                    暂停
                  </button>
                  <button
                    className="button primary"
                    disabled={transitionPending}
                    onClick={() => transitionTo('completed')}
                  >
                    <Check />
                    完成
                  </button>
                </>
              )}
              {task.status === 'paused' && (
                <>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('in_progress')}>
                    <Play />
                    继续
                  </button>
                  <button
                    className="button primary"
                    disabled={transitionPending}
                    onClick={() => transitionTo('completed')}
                  >
                    <Check />
                    完成
                  </button>
                </>
              )}
              {task.status === 'completed' && (
                <button className="button" disabled={transitionPending} onClick={() => transitionTo('in_progress')}>
                  <Play />
                  重新打开
                </button>
              )}
            </div>
          </>
        )}
      </section>

      <section>
        <p className="inspector-label">任务记录</p>
        {!readOnly && (
          <form
            className="comment-compose"
            onSubmit={(event) => {
              event.preventDefault();
              if (comment.trim())
                onCreateComment(comment.trim(), commentKind, () =>
                  setComment((current) => (current === comment ? '' : current))
                );
            }}
          >
            <div className="comment-kind-picker" role="group" aria-label="评论类型">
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
              aria-label="任务评论"
              rows={2}
              maxLength={4000}
              value={comment}
              onChange={setComment}
              placeholder="记录进展、决策或里程碑"
              autoFocus={autoFocusComment}
              trailing={
                <button
                  className="icon-button primary-icon"
                  type="submit"
                  disabled={!comment.trim() || commentPending}
                  aria-label="提交评论"
                  data-tooltip="提交评论"
                >
                  <Send />
                </button>
              }
            />
          </form>
        )}
        {comments.length ? (
          <div className="comment-list">
            {comments.map((item) => (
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
          <p className="muted">暂无评论</p>
        )}
      </section>

      <section>
        <details>
          <summary>状态历史 ({history.length}) ▸</summary>
          {history.length ? (
            <div className="history-list">
              {history.map((change) => (
                <div key={change.id}>
                  <i />
                  <span>
                    {taskStatusText[change.fromStatus]} → {taskStatusText[change.toStatus]}
                    {change.comment && <em>{change.comment}</em>}
                    <time>{formatDate(change.changedAt)}</time>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">尚无状态变化</p>
          )}
        </details>
      </section>
    </div>
  );
}
