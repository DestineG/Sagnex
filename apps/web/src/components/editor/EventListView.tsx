import { canvasTopics } from './CanvasTopics';
import type { Comment, EventGraph, Task, TaskStatus } from '@sagnex/contracts';
import {
  ArchiveRestore,
  Bookmark,
  Check,
  CheckCircle2,
  Circle,
  CirclePlay,
  PauseCircle,
  Pin,
  Plus
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { commentKindText, formatDate, taskStatusText } from '../../api';

interface EventListViewProps {
  graph: EventGraph;
  selectedTaskId: string | null;
  selectedTaskIds: string[];
  showArchived: boolean;
  onSelectTask: (taskId: string) => void;
  onToggleTask: (taskId: string) => void;
  onQuickCreateTask: (title: string) => Promise<void>;
  onQuickTransition: (taskId: string, toStatus: TaskStatus) => void;
  onRestoreTask: (taskId: string) => void;
  creatingTask: boolean;
  transitioning: boolean;
}

const STATUS_ORDER: Record<TaskStatus, number> = {
  in_progress: 0,
  paused: 1,
  not_started: 2,
  completed: 3
};

function ListStatusIcon({ status }: { status: TaskStatus }) {
  if (status === 'in_progress') return <CirclePlay className="task-dot running" />;
  if (status === 'paused') return <PauseCircle className="task-dot paused" />;
  if (status === 'completed') return <CheckCircle2 className="task-dot completed" />;
  return <Circle className="task-dot idle" />;
}

export function EventListView({
  graph,
  selectedTaskId,
  selectedTaskIds,
  showArchived,
  onSelectTask,
  onToggleTask,

  onQuickCreateTask,
  onQuickTransition,
  onRestoreTask,
  creatingTask,
  transitioning
}: EventListViewProps) {
  const [quickTitle, setQuickTitle] = useState('');
  const readOnly = Boolean(graph.archivedAt);
  const focusedSet = useMemo(() => new Set(graph.focusedTaskIds), [graph.focusedTaskIds]);
  const moveSet = useMemo(() => new Set(selectedTaskIds), [selectedTaskIds]);

  const latestCommentByTask = useMemo(() => {
    const map = new Map<string, Comment>();
    for (const comment of graph.previewLatestComments) {
      if (!comment.taskId) continue;
      const existing = map.get(comment.taskId);
      if (!existing || comment.createdAt > existing.createdAt) {
        map.set(comment.taskId, comment);
      }
    }
    return map;
  }, [graph.previewLatestComments]);

  const liveTasks = useMemo(
    () =>
      [...graph.tasks.filter((task) => task.archivedAt == null)].sort(
        (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt.localeCompare(a.updatedAt)
      ),
    [graph.tasks]
  );

  const archivedTasks = useMemo(() => graph.tasks.filter((task) => task.archivedAt != null), [graph.tasks]);

  async function submitQuickAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || readOnly) return;
    await onQuickCreateTask(trimmed);
    setQuickTitle('');
  }

  const groups = useMemo(() => {
    const topics = canvasTopics(liveTasks, graph.dependencies, null).topics;
    const owners = new Map<string, string>();
    // Prefer direct membership over an inherited topic, then use stable creation order.
    const ordered = [...topics].sort(
      (a, b) => a.head.createdAt.localeCompare(b.head.createdAt) || a.head.id.localeCompare(b.head.id)
    );
    const direct = new Map<string, Set<string>>();
    for (const edge of graph.dependencies) {
      if (edge.retiredAt) continue;
      const ids = direct.get(edge.sourceTaskId) ?? new Set<string>();
      ids.add(edge.targetTaskId);
      direct.set(edge.sourceTaskId, ids);
    }
    for (const { head } of ordered)
      for (const id of direct.get(head.id) ?? []) if (!owners.has(id)) owners.set(id, head.id);
    for (const { head, ids } of ordered) for (const id of ids) if (!owners.has(id)) owners.set(id, head.id);
    return topics.map(({ head }) => ({
      head,
      children: liveTasks.filter((t) => t.nodeKind !== 'head' && owners.get(t.id) === head.id)
    }));
  }, [liveTasks, graph.dependencies]);
  const grouped = new Set(groups.flatMap((g) => [g.head, ...g.children]));
  function renderTaskRow(task: Task, isArchived = false) {
    const latest = latestCommentByTask.get(task.id);
    const isSelected = selectedTaskId === task.id;
    const isChecked = moveSet.has(task.id);
    const isTaskFocused = focusedSet.has(task.id);

    const isHead = task.nodeKind === 'head';
    const headProgress = task.headProgress ?? null;
    const isDerivedHead = isHead && Boolean(headProgress?.isDerived);
    const badgeLabel =
      isDerivedHead && headProgress?.isStalled
        ? `待续 · ${headProgress.completed}/${headProgress.total}`
        : isDerivedHead && headProgress
          ? `${taskStatusText[task.status]} · ${headProgress.completed}/${headProgress.total}`
          : taskStatusText[task.status];

    return (
      <div
        key={task.id}
        className={`editor-list-row status-${task.status}${isHead ? ' is-head-row' : ''}${isSelected ? ' selected' : ''}${isArchived ? ' archived' : ''}`}
        onClick={() => onSelectTask(task.id)}
      >
        {!readOnly && (
          <input
            type="checkbox"
            className="editor-list-checkbox"
            aria-label={`选择任务「${task.title}」用于批量操作`}
            checked={isChecked}
            onClick={(e) => e.stopPropagation()}
            onChange={() => onToggleTask(task.id)}
          />
        )}
        {isHead ? <Bookmark className="task-dot head-icon" /> : <ListStatusIcon status={task.status} />}
        <div className="editor-list-main">
          <div className="editor-list-title-row">
            <strong>{task.title}</strong>
            {isHead && <span className="head-kind-badge">头节点</span>}
            {isTaskFocused && (
              <span className="mini-focus-tag" title="已加入任务级关注">
                <Pin />
                关注
              </span>
            )}
            {isArchived && <span className="status-badge status-archived">已归档</span>}
          </div>
          {!latest && task.description && <p className="editor-list-desc">{task.description}</p>}
          {latest && (
            <p className="editor-list-comment">
              {latest.kind !== 'note' && (
                <span className={`comment-kind-tag kind-${latest.kind}`}>{commentKindText[latest.kind]}</span>
              )}
              <span>{latest.content}</span>
              <time>{formatDate(latest.createdAt)}</time>
            </p>
          )}
        </div>
        <div className="editor-list-actions" onClick={(e) => e.stopPropagation()}>
          <span className={`status-badge status-${task.status}`}>{badgeLabel}</span>
          {!readOnly && !isArchived && !isDerivedHead && task.status !== 'completed' && (
            <button
              type="button"
              className="button small"
              disabled={transitioning}
              aria-label={`完成任务：${task.title}`}
              onClick={() => onQuickTransition(task.id, 'completed')}
            >
              <Check />
              完成
            </button>
          )}
          {!readOnly && isArchived && (
            <button type="button" className="button small" onClick={() => onRestoreTask(task.id)}>
              <ArchiveRestore />
              恢复
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="editor-list-view" role="region" aria-label="任务清单视图">
      {!readOnly && (
        <form className="editor-quick-add" onSubmit={(e) => void submitQuickAdd(e)}>
          <input
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            maxLength={160}
            placeholder={
              graph.kind === 'collection' ? '快速添加一条待处理项，回车录入…' : '快速添加一条任务，回车录入…'
            }
            aria-label="快速新建任务"
          />
          <button className="button primary small" type="submit" disabled={!quickTitle.trim() || creatingTask}>
            <Plus />
            添加
          </button>
        </form>
      )}

      {liveTasks.length === 0 ? (
        <div className="editor-list-empty">
          <p>当前还没有活跃任务，可直接上方快速添加。</p>
        </div>
      ) : (
        <div className="editor-list-rows">
          {groups.map(({ head, children }) => (
            <section key={head.id}>
              {renderTaskRow(head)}
              <div style={{ paddingLeft: 24 }}>{children.map((t) => renderTaskRow(t))}</div>
            </section>
          ))}
          {liveTasks.filter((t) => !grouped.has(t)).map((t) => renderTaskRow(t))}
        </div>
      )}

      {showArchived && archivedTasks.length > 0 && (
        <div className="editor-list-archived-section">
          <h3>已软归档任务（{archivedTasks.length}）</h3>
          <div className="editor-list-rows">{archivedTasks.map((task) => renderTaskRow(task, true))}</div>
        </div>
      )}
    </div>
  );
}
