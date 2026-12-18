import type { Comment, CommentKind, EventGraph, StateChange, Task, TaskNodeKind, TaskStatus } from '@sagnex/contracts';
import { Archive, ArchiveRestore, Bookmark, Check, MoveRight, Pause, Pin, PinOff, Play, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, commentKindText, formatDate, taskStatusText } from '../../api';
import { EmojiTextInput } from '../EmojiTextInput';

interface TaskDraft {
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
  onUpdate: (value: { title?: string; description?: string; nodeKind?: TaskNodeKind; expectedRevision?: number; expectedEventRevision?: number }) => Promise<unknown>;
  onTransition: (status: TaskStatus, comment: string, onSuccess: () => void) => void;
  onToggleTaskFocus: () => void;
  onCreateComment: (content: string, kind: CommentKind, onSuccess: () => void) => void;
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
  onSelectTask,
  onArchiveTask,
  onOpenMoveSingle,
  transitionPending,
  focusPending,
  commentPending,
  archivePending
}: TaskInspectorProps) {
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [conflictMessage, setConflictMessage] = useState('');
  const [statusComment, setStatusComment] = useState('');
  const [comment, setComment] = useState('');
  const [commentKind, setCommentKind] = useState<CommentKind>('note');
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  const readOnly = Boolean(graph.archivedAt || task.archivedAt);
  const title = draft?.title ?? task.title;
  const description = draft?.description ?? task.description;

  const hasDirtyTitle = draft?.title !== undefined && draft.title !== task.title;
  const hasDirtyDescription = draft?.description !== undefined && draft.description !== task.description;
  const hasDirtyFields = hasDirtyTitle || hasDirtyDescription;

  function patchDraft(patch: Partial<Pick<TaskDraft, 'title' | 'description'>>) {
    setConflictMessage('');
    setDraft((current) => {
      const next: TaskDraft = {
        baseRevision: current?.baseRevision ?? task.revision,
        ...current,
        ...patch
      };
      if (next.title === task.title) delete next.title;
      if (next.description === task.description) delete next.description;
      if (next.title === undefined && next.description === undefined) return null;
      return next;
    });
  }

  useEffect(() => {
    if (readOnly || !draft || !hasDirtyFields || conflictMessage) return;
    if (draft.title !== undefined && !draft.title.trim()) return;
    const payload: { title?: string; description?: string; expectedRevision: number } = {
      expectedRevision: draft.baseRevision
    };
    if (hasDirtyTitle && draft.title !== undefined) payload.title = draft.title.trim();
    if (hasDirtyDescription && draft.description !== undefined) payload.description = draft.description;

    const snapshot = { ...draft };
    const timer = window.setTimeout(() => {
      void onUpdateRef.current(payload)
        .then((updated) => {
          const nextRevision =
            updated && typeof updated === 'object' && 'revision' in updated && typeof updated.revision === 'number'
              ? updated.revision
              : undefined;
          setDraft((current) => {
            if (!current) return null;
            const next: TaskDraft = { ...current, baseRevision: nextRevision ?? current.baseRevision };
            if (current.title === snapshot.title) delete next.title;
            if (current.description === snapshot.description) delete next.description;
            if (next.title === undefined && next.description === undefined) return null;
            return next;
          });
          setConflictMessage('');
        })
        .catch((cause) => {
          if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
            setConflictMessage('检测到外部更新（版本冲突），已停止自动覆盖本地草稿。');
          }
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [conflictMessage, draft, hasDirtyDescription, hasDirtyFields, hasDirtyTitle, readOnly]);

  function forceOverwriteLatest() {
    if (!draft) return;
    const payload: { title?: string; description?: string; expectedRevision: number } = {
      expectedRevision: task.revision
    };
    if (draft.title !== undefined && draft.title.trim()) payload.title = draft.title.trim();
    if (draft.description !== undefined) payload.description = draft.description;
    void onUpdateRef.current(payload)
      .then(() => {
        setDraft(null);
        setConflictMessage('');
      })
      .catch((cause) => {
        if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
          setConflictMessage('服务端又有新变更，请重试覆盖或放弃本地修改。');
        }
      });
  }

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

  const transitionTo = (status: TaskStatus) => onTransition(status, statusComment, () => setStatusComment(''));

  return (
    <div className="inspector-content">
      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">{isHead ? '头节点信息' : '任务信息'}</p>
          {!readOnly && (
            <button
              type="button"
              className={isTaskFocused ? 'button small active' : 'button small'}
              disabled={focusPending}
              onClick={onToggleTaskFocus}
            >
              {isTaskFocused ? <><PinOff />取消关注</> : <><Pin />{isHead ? '关注此专题' : '关注此任务'}</>}
            </button>
          )}
        </div>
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
                disabled={kindPending}
                onClick={() => switchNodeKind('head')}
              >
                <Bookmark />头节点
              </button>
            </div>
            {isDerivedHead && (
              <p className="muted">
                切回普通任务后，将恢复其原存储状态「{taskStatusText[task.storedStatus ?? 'not_started']}」，且出边恢复为时序门控依赖。
              </p>
            )}
          </div>
        )}
        {task.archivedAt && <p className="module-notice error">该任务已软归档，恢复后可继续推进或编辑。</p>}
        {conflictMessage && (
          <div className="error-banner conflict-banner" role="alert">
            <p>{conflictMessage}</p>
            <div className="conflict-actions">
              <button type="button" className="button small" onClick={() => { setDraft(null); setConflictMessage(''); }}>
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
          <textarea rows={4} value={description} onChange={(event) => patchDraft({ description: event.target.value })} disabled={readOnly} />
        </label>
        {incomingTopics.length > 0 && (
          <div className="field compact">
            <span>所属主题</span>
            <div className="dependency-list">
              {incomingTopics.map((item) => (
                <button type="button" key={item.id} onClick={() => onSelectTask(item.id)}>
                  {item.title}<i>{item.headProgress?.isDerived ? `${item.headProgress.completed}/${item.headProgress.total}` : taskStatusText[item.status]}</i>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="field compact">
          <span>前置任务</span>
          {incomingDeps.length ? (
            <div className="dependency-list">
              {incomingDeps.map((item) => (
                <button type="button" key={item.id} onClick={() => onSelectTask(item.id)}>
                  {item.title}<i>{taskStatusText[item.status]}</i>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">无</p>
          )}
        </div>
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
        {isHead && !isDerivedHead && (
          <p className="muted">当前无下游子任务，可手动设置默认状态。</p>
        )}
        {!readOnly && !isDerivedHead && (
          <>
            <label className="field compact status-comment">
              <span>本次状态备注（可选）</span>
              <EmojiTextInput rows={2} value={statusComment} onChange={setStatusComment} maxLength={500} />
            </label>
            <div className="task-actions">
              {task.status === 'not_started' && (
                <>
                  <button className="button primary" disabled={transitionPending} onClick={() => transitionTo('in_progress')}>
                    <Play />开始
                  </button>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('completed')}>
                    <Check />直接完成
                  </button>
                </>
              )}
              {task.status === 'in_progress' && (
                <>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('paused')}>
                    <Pause />暂停
                  </button>
                  <button className="button primary" disabled={transitionPending} onClick={() => transitionTo('completed')}>
                    <Check />完成
                  </button>
                </>
              )}
              {task.status === 'paused' && (
                <>
                  <button className="button" disabled={transitionPending} onClick={() => transitionTo('in_progress')}>
                    <Play />继续
                  </button>
                  <button className="button primary" disabled={transitionPending} onClick={() => transitionTo('completed')}>
                    <Check />完成
                  </button>
                </>
              )}
              {task.status === 'completed' && (
                <button className="button" disabled={transitionPending} onClick={() => transitionTo('in_progress')}>
                  <Play />重新打开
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
              if (comment.trim()) onCreateComment(comment.trim(), commentKind, () => setComment(''));
            }}
          >
            <div className="comment-kind-picker" role="group" aria-label="评论类型">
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
        <p className="inspector-label">状态历史</p>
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
      </section>

      {!graph.archivedAt && (
        <section className="task-inspector-footer-actions">
          {!task.archivedAt ? (
            <>
              <button type="button" className="button small" onClick={onOpenMoveSingle}>
                <MoveRight />迁移到其他事件…
              </button>
              <button
                type="button"
                className="button small danger-text"
                disabled={archivePending}
                onClick={() => onArchiveTask(true)}
              >
                <Archive />{archivePending ? '归档中...' : '软归档任务'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button small"
              disabled={archivePending}
              onClick={() => onArchiveTask(false)}
            >
              <ArchiveRestore />恢复任务
            </button>
          )}
        </section>
      )}
    </div>
  );
}
