import type { Comment, CommentKind, EventGraph, StateChange, Task, TaskStatus } from '@sagnex/contracts';
import { Archive, ArchiveRestore, Check, MoveRight, Pause, Pin, PinOff, Play, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { commentKindText, formatDate, taskStatusText } from '../../api';
import { EmojiTextInput } from '../EmojiTextInput';

interface TaskInspectorProps {
  graph: EventGraph;
  task: Task;
  isTaskFocused: boolean;
  history: StateChange[];
  comments: Comment[];
  autoFocusComment?: boolean;
  onUpdate: (value: { title?: string; description?: string; expectedRevision?: number }) => void;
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
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [statusComment, setStatusComment] = useState('');
  const [comment, setComment] = useState('');
  const [commentKind, setCommentKind] = useState<CommentKind>('note');

  const readOnly = Boolean(graph.archivedAt || task.archivedAt);

  useEffect(() => {
    if (readOnly || !title.trim() || (title === task.title && description === task.description)) return;
    const timer = window.setTimeout(
      () => onUpdate({ title: title.trim(), description, expectedRevision: task.revision }),
      600
    );
    return () => window.clearTimeout(timer);
  }, [description, onUpdate, readOnly, task.description, task.revision, task.title, title]);

  const incoming = graph.dependencies
    .filter((edge) => edge.retiredAt == null && edge.targetTaskId === task.id)
    .map((edge) => graph.tasks.find((candidate) => candidate.id === edge.sourceTaskId && candidate.archivedAt == null))
    .filter(Boolean) as Task[];

  const transitionTo = (status: TaskStatus) => onTransition(status, statusComment, () => setStatusComment(''));

  return (
    <div className="inspector-content">
      <section>
        <div className="inspector-section-head">
          <p className="inspector-label">任务信息</p>
          {!readOnly && (
            <button
              type="button"
              className={isTaskFocused ? 'button small active' : 'button small'}
              disabled={focusPending}
              onClick={onToggleTaskFocus}
            >
              {isTaskFocused ? <><PinOff />取消关注</> : <><Pin />关注此任务</>}
            </button>
          )}
        </div>
        {task.archivedAt && <p className="module-notice error">该任务已软归档，恢复后可继续推进或编辑。</p>}
        <label className="field compact">
          <span>标题</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} disabled={readOnly} />
        </label>
        <label className="field compact">
          <span>简介</span>
          <textarea rows={4} value={description} onChange={(event) => setDescription(event.target.value)} disabled={readOnly} />
        </label>
        <div className="field compact">
          <span>前置任务</span>
          {incoming.length ? (
            <div className="dependency-list">
              {incoming.map((item) => (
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
        <strong>{taskStatusText[task.status]}</strong>
        {!readOnly && (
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
