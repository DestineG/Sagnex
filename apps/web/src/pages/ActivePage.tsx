import { addCalendarDays, dayDifference, shanghaiDate } from '@sagnex/core';
import type { UpcomingDue, Comment, EventSummary, FocusEventGroup, Task, TaskStatus } from '@sagnex/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toBlob } from 'html-to-image';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleCheck,
  CirclePlay,
  Compass,
  Download,
  GitBranch,
  Inbox,
  List,
  PauseCircle,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  X
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  commentKindText,
  downloadBlob,
  exportStamp,
  formatDate,
  getEventStatusLabel,
  taskStatusText
} from '../api';
import { ActiveFocusGraph } from '../components/ActiveFocusGraph';
import { EventFormDialog } from '../components/EventFormDialog';
import { EventTagSummary } from '../components/EventTagSummary';
import { KindBadge } from '../components/KindBadge';
import { PriorityBadge } from '../components/PriorityBadge';

const TASK_DISPLAY_WEIGHT: Record<TaskStatus, number> = {
  in_progress: 0,
  paused: 1,
  not_started: 2,
  completed: 3
};

function TaskStatusDot({ status }: { status: TaskStatus }) {
  if (status === 'in_progress') return <CirclePlay className="task-dot running" aria-label={taskStatusText[status]} />;
  if (status === 'paused') return <PauseCircle className="task-dot paused" aria-label={taskStatusText[status]} />;
  if (status === 'completed') return <CheckCircle2 className="task-dot completed" aria-label={taskStatusText[status]} />;
  return <Circle className="task-dot idle" aria-label={taskStatusText[status]} />;
}

function getLatestCommentMap(comments: readonly Comment[]): Map<string, Comment> {
  const map = new Map<string, Comment>();
  for (const comment of comments) {
    if (!comment.taskId) continue;
    const prev = map.get(comment.taskId);
    if (!prev || comment.createdAt > prev.createdAt) map.set(comment.taskId, comment);
  }
  return map;
}

function pickDisplayTasks(group: FocusEventGroup): Task[] {
  const live = group.tasks.filter((task) => task.archivedAt == null);
  const explicitSet = new Set(group.event.focusedTaskIds);
  const prioritized = explicitSet.size > 0
    ? live.filter((task) => explicitSet.has(task.id))
    : live.filter((task) => task.status !== 'completed');
  const pool = prioritized.length > 0 ? prioritized : live;
  return [...pool].sort((a, b) =>
    TASK_DISPLAY_WEIGHT[a.status] - TASK_DISPLAY_WEIGHT[b.status] ||
    b.statusChangedAt.localeCompare(a.statusChangedAt) ||
    a.id.localeCompare(b.id)
  );
}

function ProjectFocusCard({
  group,
  onOpenEvent,
  onOpenTask,
  onAddComment,
  onRemoveFocus,
  removing
}: {
  group: FocusEventGroup;
  onOpenEvent: () => void;
  onOpenTask: (taskId: string) => void;
  onAddComment: (taskId: string) => void;
  onRemoveFocus: () => void;
  removing: boolean;
}) {
  const { event } = group;
  const statusInfo = getEventStatusLabel(event);
  const isPaused = event.projectExecutionStatus === 'paused';
  const graphTasks = event.previewTasks.length > 0 ? event.previewTasks : group.tasks;
  const graphComments = group.latestComments.length > 0 ? group.latestComments : event.previewLatestComments;
  const completed = event.taskCounts.completed;
  const total = event.taskCounts.total;

  return (
    <article className={`event-card ${statusInfo.toneClass} priority-${event.priority}`}>
      <button className="event-card-open" type="button" aria-label={`打开${event.title}`} onClick={onOpenEvent} />
      <div className="event-card-head">
        <div className="event-card-summary">
          <div className="event-card-title-row">
            <h2>{event.title}</h2>
            <PriorityBadge priority={event.priority} />
          </div>
          <p>{event.description || '暂无简介'}</p>
          <EventTagSummary labels={event.labels} className="event-card-tags" onOpen={onOpenEvent} />
        </div>
        <div className="event-card-progress">
          <div className="active-task-counts">
            <span className={event.taskCounts.inProgress === 0 ? 'event-stat running zero' : 'event-stat running'} aria-label={`${event.taskCounts.inProgress} 个进行中任务`}><CirclePlay /><strong>{event.taskCounts.inProgress}</strong></span>
            <span className={event.taskCounts.paused === 0 ? 'event-stat paused zero' : 'event-stat paused'} aria-label={`${event.taskCounts.paused} 个暂停任务`}><PauseCircle /><strong>{event.taskCounts.paused}</strong></span>
          </div>
          <span className="event-completion" aria-label={`完成 ${completed} / ${total}`}><CircleCheck /><strong>{completed} / {total}</strong></span>
          <span className="progress"><i style={{ width: `${total ? (completed / total) * 100 : 0}%` }} /></span>
        </div>
      </div>
      <ActiveFocusGraph
        tone={isPaused ? 'paused' : 'default'}
        tasks={graphTasks}
        dependencies={event.previewDependencies}
        focusTaskId={event.previewFocusTaskId ?? group.tasks[0]?.id ?? null}
        focusedTaskIds={event.focusedTaskIds}
        latestComments={graphComments}
        onCanvasClick={onOpenEvent}
        onTaskClick={onOpenTask}
        onAddComment={onAddComment}
      />
      <footer className="event-card-foot">
        <span className={`event-card-status ${statusInfo.toneClass}`}>
          {isPaused ? <PauseCircle /> : <CirclePlay />}
          <span>{statusInfo.label}</span>
        </span>
        <time>更新于 {formatDate(event.updatedAt)}</time>
        <button
          className="focus-unpin-btn"
          type="button"
          aria-label={`移出关注：${event.title}`}
          title="移出关注"
          disabled={removing}
          onClick={(click) => { click.stopPropagation(); onRemoveFocus(); }}
        >
          <PinOff />
        </button>
      </footer>
    </article>
  );
}

function DomainOrCollectionFocusCard({
  group,
  onOpenEvent,
  onOpenTask,
  onAddComment,
  onRemoveFocus,
  removing
}: {
  group: FocusEventGroup;
  onOpenEvent: () => void;
  onOpenTask: (taskId: string) => void;
  onAddComment: (taskId: string) => void;
  onRemoveFocus: () => void;
  removing: boolean;
}) {
  const [showDag, setShowDag] = useState(false);
  const { event } = group;
  const statusInfo = getEventStatusLabel(event);
  const displayTasks = useMemo(() => pickDisplayTasks(group), [group]);
  const visibleTasks = displayTasks.slice(0, 4);
  const hiddenCount = Math.max(0, displayTasks.length - visibleTasks.length);
  const latestByTask = useMemo(() => getLatestCommentMap(group.latestComments), [group.latestComments]);
  const blockerByTask = useMemo(() => new Map(group.blockers.map((entry) => [entry.taskId, entry.prerequisites])), [group.blockers]);
  const pendingCount = event.taskCounts.total - event.taskCounts.completed;
  const graphTasks = event.previewTasks.length > 0 ? event.previewTasks : group.tasks;
  const graphComments = group.latestComments.length > 0 ? group.latestComments : event.previewLatestComments;

  return (
    <article className={`focus-compact-card kind-${event.kind} priority-${event.priority}`}>
      <header className="focus-compact-head">
        <div className="focus-compact-title-wrap" onClick={onOpenEvent} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenEvent(); } }}>
          <div className="event-card-title-row">
            <h3>{event.title}</h3>
            <KindBadge kind={event.kind} />
            <PriorityBadge priority={event.priority} />
          </div>
          {event.labels.length > 0 && <EventTagSummary labels={event.labels} className="focus-compact-tags" onOpen={onOpenEvent} />}
        </div>
        <div className="focus-compact-head-actions">
          <span className="focus-compact-metric">
            {event.kind === 'collection' ? `待处理 ${pendingCount}` : `进行中 ${event.taskCounts.inProgress} · 单元 ${event.taskCounts.total}`}
          </span>
          <button
            className="button small subtle-toggle"
            type="button"
            onClick={() => setShowDag((current) => !current)}
          >
            {showDag ? <><List />收起 DAG</> : <><GitBranch />展开 DAG</>}
          </button>
        </div>
      </header>

      {showDag ? (
        <div className="focus-compact-dag">
          <ActiveFocusGraph
            tasks={graphTasks}
            dependencies={event.previewDependencies}
            focusTaskId={event.previewFocusTaskId ?? visibleTasks[0]?.id ?? null}
            focusedTaskIds={event.focusedTaskIds}
            latestComments={graphComments}
            onCanvasClick={onOpenEvent}
            onTaskClick={onOpenTask}
            onAddComment={onAddComment}
          />
        </div>
      ) : (
        <div className="focus-task-list">
          {visibleTasks.length === 0 ? (
            <p className="focus-task-empty">当前暂无待推进任务</p>
          ) : (
            visibleTasks.map((task) => {
              const latest = latestByTask.get(task.id);
              const prerequisites = blockerByTask.get(task.id) ?? [];
              return (
                <button
                  key={task.id}
                  type="button"
                  className={`focus-task-row status-${task.status}`}
                  onClick={() => onOpenTask(task.id)}
                >
                  <div className="focus-task-row-main">
                    <TaskStatusDot status={task.status} />
                    <span className="focus-task-title">{task.title}</span>
                    {prerequisites.length > 0 && (
                      <span className="focus-blocker-pill" title={`前置未完成：${prerequisites.map((p) => p.title).join('、')}`}>
                        阻塞：{prerequisites.map((p) => p.title).join('、')}
                      </span>
                    )}
                  </div>
                  {latest && (
                    <p className="focus-task-comment">
                      {latest.kind !== 'note' && <span className={`comment-kind-tag kind-${latest.kind}`}>{commentKindText[latest.kind]}</span>}
                      <span>{latest.content}</span>
                    </p>
                  )}
                </button>
              );
            })
          )}
          {hiddenCount > 0 && (
            <button type="button" className="focus-task-more" onClick={onOpenEvent}>
              查看其余 +{hiddenCount} 项任务 →
            </button>
          )}
        </div>
      )}

      <footer className="focus-compact-foot">
        <span className={`event-card-status ${statusInfo.toneClass}`}>{statusInfo.label}</span>
        <time>更新于 {formatDate(event.updatedAt)}</time>
        <button
          className="focus-unpin-btn"
          type="button"
          aria-label={`移出关注：${event.title}`}
          title="移出关注"
          disabled={removing}
          onClick={onRemoveFocus}
        >
          <PinOff />
        </button>
      </footer>
    </article>
  );
}

function PracticeFocusTile({
  group,
  onOpenEvent,
  onOpenTask,
  onRemoveFocus,
  removing
}: {
  group: FocusEventGroup;
  onOpenEvent: () => void;
  onOpenTask: (taskId: string) => void;
  onRemoveFocus: () => void;
  removing: boolean;
}) {
  const { event } = group;
  const displayTasks = useMemo(() => pickDisplayTasks(group).slice(0, 4), [group]);
  const latestLog = useMemo(() => {
    if (group.latestComments.length === 0) return null;
    return [...group.latestComments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  }, [group.latestComments]);

  return (
    <article className={`practice-strip-card priority-${event.priority}`}>
      <div className="practice-strip-top">
        <button type="button" className="practice-strip-title" onClick={onOpenEvent}>
          <strong>{event.title}</strong>
          <KindBadge kind="practice" />
          <PriorityBadge priority={event.priority} />
        </button>
        <button
          className="focus-unpin-btn"
          type="button"
          aria-label={`移出关注：${event.title}`}
          title="移出关注"
          disabled={removing}
          onClick={onRemoveFocus}
        >
          <PinOff />
        </button>
      </div>
      {displayTasks.length > 0 && (
        <div className="practice-track-pills">
          {displayTasks.map((task) => (
            <button key={task.id} type="button" className={`practice-track-pill status-${task.status}`} onClick={() => onOpenTask(task.id)}>
              <TaskStatusDot status={task.status} />
              <span>{task.title}</span>
            </button>
          ))}
        </div>
      )}
      <p className="practice-latest-log">
        {latestLog ? (
          <>
            <time>{formatDate(latestLog.createdAt)}</time>
            <span>{latestLog.content}</span>
          </>
        ) : (
          <span className="muted">近期暂无修炼记录</span>
        )}
      </p>
    </article>
  );
}

function DueStrip({ due }: { due: UpcomingDue }) {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const { total, items, asOfDate } = due;
  const remaining = total - items.length;
  const past = due.overdueTotal - items.filter(item => item.dueDate < asOfDate).length;
  return (
    <section className="due-strip" aria-label="最近截止">
      <header>
        <h2>最近截止</h2><span>{total} 项</span>
        {remaining > 0 && <span>另有 {remaining} 项未列，其中 {past} 项逾期</span>}
        {total > 3 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开 ' + items.length + ' 项'}
        </button>}
      </header>
      {items.slice(0, expanded ? 15 : 3).map(item => {
        const delta = dayDifference(item.dueDate, asOfDate);
        const date = item.dueDate.startsWith(asOfDate.slice(0, 4)) ? item.dueDate.slice(5) : item.dueDate;
        return <button key={item.taskId} type="button" className="due-row"
          onClick={() => navigate('/events/' + item.eventId + '?task=' + item.taskId, { state: { returnTo: '/' } })}>
          <time dateTime={item.dueDate} title={item.dueDate} className={delta < 0 ? 'past' : ''}>
            {delta < 0 ? '已过 ' + -delta + ' 天' : delta === 0 ? '今天' : date}
          </time>
          <strong>{item.title}</strong>
          <span className="due-event">{item.eventTitle}</span>
          {(item.status === 'paused' || item.blockerCount > 0) && <span className="due-flags">
            {item.status === 'paused' && '暂停 '}
            {item.blockerCount > 0 && '前置未完成 ×' + item.blockerCount}
          </span>}
        </button>;
      })}
    </section>
  );
}

export function ActivePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const exportRef = useRef<HTMLDivElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [unfocusedDrawerOpen, setUnfocusedDrawerOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const focusQuery = useQuery({
    queryKey: ['focus'],
    queryFn: api.getFocus,
    refetchOnMount: 'always'
  });
  const workspace = focusQuery.data;
  useEffect(() => {
    let timer: number;
    function refresh() {
      void queryClient.invalidateQueries({ queryKey: ['focus'] });
      schedule();
    }
    function schedule() {
      window.clearTimeout(timer);
      const now = new Date();
      const next = addCalendarDays(shanghaiDate(now), 1);
      timer = window.setTimeout(refresh, Date.parse(next + 'T00:00:00+08:00') - now.getTime() + 100);
    }
    function resume() {
      if (document.visibilityState === 'visible') refresh();
    }
    schedule();
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [queryClient]);
  const { data: labels = [] } = useQuery({ queryKey: ['labels'], queryFn: api.listLabels });
  const unfocusedQuery = useInfiniteQuery({
    queryKey: ['events', 'active-unfocused'],
    queryFn: ({ pageParam }) => api.listEvents({
      active: true,
      focused: false,
      archived: false,
      limit: 50,
      cursor: pageParam
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    enabled: unfocusedDrawerOpen
  });
  const unfocusedEvents = useMemo(() => {
    const seen = new Set<string>();
    const list: EventSummary[] = [];
    for (const page of unfocusedQuery.data?.pages ?? []) {
      for (const event of page.events) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        list.push(event);
      }
    }
    return list;
  }, [unfocusedQuery.data]);

  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['focus'] }),
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['review'] }),
      queryClient.invalidateQueries({ queryKey: ['timeline'] })
    ]);
  };

  const createEvent = useMutation({
    mutationFn: api.createEvent,
    onSuccess: async (event) => {
      await refreshAll();
      setCreateOpen(false);
      navigate(`/events/${event.id}`, { state: { returnTo: '/' } });
    }
  });

  const removeFocus = useMutation({
    mutationFn: (eventId: string) => api.removeFocus({ eventId, scope: 'all' }),
    onSuccess: refreshAll,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '移出关注失败')
  });

  const addEventFocus = useMutation({
    mutationFn: (eventId: string) => api.setFocus({ target: { type: 'event', eventId }, focused: true }),
    onSuccess: refreshAll,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '加入关注失败')
  });

  async function createLabel(name: string) {
    const label = await api.createLabel({ name, color: '#176b4b' });
    await queryClient.invalidateQueries({ queryKey: ['labels'] });
    return label;
  }

  const projects = workspace?.projects ?? [];
  const domainsAndCollections = workspace?.domainsAndCollections ?? [];
  const practices = workspace?.practices ?? [];
  const totalFocused = projects.length + domainsAndCollections.length + practices.length;

  const summaryText = [
    projects.length > 0 ? `阶段战役 ${projects.length}` : '',
    domainsAndCollections.length > 0 ? `聚焦专项 ${domainsAndCollections.length}` : '',
    practices.length > 0 ? `持续修炼 ${practices.length}` : ''
  ].filter(Boolean).join(' · ');

  const inboxCount = workspace?.inboxPendingCount ?? 0;
  const attentionCampaignCount = (workspace?.stalledProjectCount ?? 0) + (workspace?.readyToArchiveProjectCount ?? 0);
  const activeUnfocusedCount = workspace?.activeUnfocusedCount ?? 0;
  const showGovernance = inboxCount > 0 || attentionCampaignCount > 0 || activeUnfocusedCount > 0;

  async function exportPage() {
    if (!exportRef.current || totalFocused === 0) return;
    setExporting(true);
    setError('');
    await new Promise(requestAnimationFrame);
    try {
      const blob = await toBlob(exportRef.current, {
        pixelRatio: 2,
        backgroundColor: getComputedStyle(exportRef.current).backgroundColor,
        cacheBust: true
      });
      if (!blob) throw new Error('无法生成图片');
      downloadBlob(`sagnex-focus-${exportStamp()}.png`, blob);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="page focus-workbench-page">
      <header className="page-head active-page-head">
        <div className="active-page-title">
          <h1>聚焦工作台</h1>
          {summaryText && <span className="active-page-summary">{summaryText}</span>}
        </div>
        <div className="head-actions">
          <button className="button" type="button" onClick={exportPage} disabled={totalFocused === 0 || exporting}>
            <Download />{exporting ? '生成中' : '导出快照'}
          </button>
          <button className="button primary" type="button" onClick={() => setCreateOpen(true)}>
            <Plus />新建事件
          </button>
        </div>
      </header>

      {error && <p className="page-error">{error}</p>}

      {showGovernance && (
        <div className="governance-strip" role="region" aria-label="治理提醒">
          {inboxCount > 0 && (
            <button
              type="button"
              className="governance-pill inbox"
              onClick={() => navigate(workspace?.inboxEventId ? `/events/${workspace.inboxEventId}` : '/memory?kind=collection', { state: { returnTo: '/' } })}
            >
              <Inbox />
              <span>Inbox 待分流 <strong>{inboxCount}</strong></span>
            </button>
          )}
          {attentionCampaignCount > 0 && (
            <button
              type="button"
              className="governance-pill warning"
              onClick={() => navigate('/timeline?tab=review')}
            >
              <AlertTriangle />
              <span>卡滞/待归档战役 <strong>{attentionCampaignCount}</strong></span>
            </button>
          )}
          {activeUnfocusedCount > 0 && (
            <button
              type="button"
              className={unfocusedDrawerOpen ? 'governance-pill active-unfocused open' : 'governance-pill active-unfocused'}
              aria-expanded={unfocusedDrawerOpen}
              onClick={() => setUnfocusedDrawerOpen((open) => !open)}
            >
              <Sparkles />
              <span>活跃未关注 <strong>{activeUnfocusedCount}</strong></span>
            </button>
          )}
        </div>
      )}

      {unfocusedDrawerOpen && (
        <aside className="unfocused-drawer" aria-label="活跃但未关注的事件">
          <header className="unfocused-drawer-head">
            <div>
              <strong>活跃但未关注</strong>
              <span>以下事件存在进行中任务，但不在当前 L2 工作集中</span>
            </div>
            <button type="button" className="icon-button" aria-label="关闭活跃未关注列表" onClick={() => setUnfocusedDrawerOpen(false)}>
              <X />
            </button>
          </header>
          {unfocusedQuery.isLoading ? (
            <p className="unfocused-drawer-empty">正在读取...</p>
          ) : unfocusedQuery.error && unfocusedEvents.length === 0 ? (
            <div className="inline-retry-banner" role="alert">
              <span>{unfocusedQuery.error instanceof Error ? unfocusedQuery.error.message : '加载活跃未关注事件失败'}</span>
              <button type="button" className="button small" onClick={() => void unfocusedQuery.refetch()}>重新加载</button>
            </div>
          ) : unfocusedEvents.length === 0 ? (
            <p className="unfocused-drawer-empty">所有活跃事件均已在当前关注中。</p>
          ) : (
            <>
              {unfocusedQuery.error && (
                <div className="inline-retry-banner" role="alert">
                  <span>{unfocusedQuery.error instanceof Error ? unfocusedQuery.error.message : '加载更多失败'}</span>
                  <button type="button" className="button small" onClick={() => void unfocusedQuery.refetch()}>重试</button>
                </div>
              )}
              <div className="unfocused-drawer-list">
                {unfocusedEvents.map((event) => (
                  <div key={event.id} className="unfocused-drawer-row">
                    <button
                      type="button"
                      className="unfocused-drawer-info"
                      onClick={() => navigate(`/events/${event.id}`, { state: { returnTo: '/' } })}
                    >
                      <strong>{event.title}</strong>
                      <KindBadge kind={event.kind} showProject />
                      <PriorityBadge priority={event.priority} />
                      <span className="muted">进行中 {event.taskCounts.inProgress}</span>
                    </button>
                    <button
                      type="button"
                      className="button small primary"
                      disabled={addEventFocus.isPending}
                      onClick={() => addEventFocus.mutate(event.id)}
                    >
                      <Pin />加入关注
                    </button>
                  </div>
                ))}
              </div>
              {unfocusedQuery.hasNextPage && (
                <div className="load-more-row">
                  <button
                    type="button"
                    className="button small"
                    disabled={unfocusedQuery.isFetchingNextPage}
                    onClick={() => void unfocusedQuery.fetchNextPage()}
                  >
                    {unfocusedQuery.isFetchingNextPage ? '加载中...' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
      )}

      {workspace?.upcomingDue && workspace.upcomingDue.total > 0 && <DueStrip due={workspace.upcomingDue} />}

      {focusQuery.error && workspace && (
        <div className="inline-retry-banner" role="alert">
          <span>{focusQuery.error instanceof Error ? focusQuery.error.message : '刷新聚焦工作台失败'}</span>
          <button type="button" className="button small" onClick={() => void focusQuery.refetch()}>重试</button>
        </div>
      )}

      {focusQuery.isLoading ? (
        <div className="empty-state">正在加载聚焦工作台...</div>
      ) : focusQuery.error && !workspace ? (
        <div className="empty-state" role="alert">
          <h2>无法加载聚焦工作台</h2>
          <p>{focusQuery.error instanceof Error ? focusQuery.error.message : '加载聚焦数据失败'}</p>
          <div className="empty-state-actions">
            <button className="button primary" type="button" onClick={() => void focusQuery.refetch()}>
              重新加载
            </button>
          </div>
        </div>
      ) : totalFocused === 0 ? (
        <div className="empty-state">
          <h2>当前工作集为空</h2>
          <p>日常 80% 交给便签与 Agent，这里只放本阶段主动决定推进的核心事项。</p>
          <div className="empty-state-actions">
            <button className="button primary" type="button" onClick={() => navigate('/memory')}>
              <Compass />前往主存全景挑选
            </button>
            {activeUnfocusedCount > 0 && (
              <button className="button" type="button" onClick={() => setUnfocusedDrawerOpen(true)}>
                <Sparkles />查看活跃未关注 ({activeUnfocusedCount})
              </button>
            )}
            <button className="button" type="button" onClick={() => setCreateOpen(true)}>
              <Plus />新建事件
            </button>
          </div>
        </div>
      ) : (
        <div ref={exportRef} className={exporting ? 'active-export exporting' : 'active-export'}>
          <div className="snapshot-heading">
            <div className="snapshot-heading-main">
              <strong>SAGNEX · 聚焦工作台</strong>
              {summaryText && <span className="snapshot-heading-summary">{summaryText}</span>}
            </div>
            <span>{new Date().toLocaleString('zh-CN')}</span>
          </div>

          {projects.length > 0 && (
            <section className="focus-section focus-section-projects" aria-label="阶段战役">
              <header className="focus-section-head">
                <h2>阶段战役</h2>
                <span>{projects.length}</span>
              </header>
              <div className="active-grid">
                {projects.map((group) => (
                  <ProjectFocusCard
                    key={group.event.id}
                    group={group}
                    removing={removeFocus.isPending}
                    onOpenEvent={() => navigate(`/events/${group.event.id}`, { state: { returnTo: '/' } })}
                    onOpenTask={(taskId) => navigate(`/events/${group.event.id}?task=${taskId}`, { state: { returnTo: '/' } })}
                    onAddComment={(taskId) => navigate(`/events/${group.event.id}?task=${taskId}&comment=1`, { state: { returnTo: '/' } })}
                    onRemoveFocus={() => removeFocus.mutate(group.event.id)}
                  />
                ))}
              </div>
            </section>
          )}

          {domainsAndCollections.length > 0 && (
            <section className="focus-section focus-section-domains" aria-label="聚焦专项">
              <header className="focus-section-head">
                <h2>聚焦专项</h2>
                <span>{domainsAndCollections.length}</span>
              </header>
              <div className="focus-compact-grid">
                {domainsAndCollections.map((group) => (
                  <DomainOrCollectionFocusCard
                    key={group.event.id}
                    group={group}
                    removing={removeFocus.isPending}
                    onOpenEvent={() => navigate(`/events/${group.event.id}`, { state: { returnTo: '/' } })}
                    onOpenTask={(taskId) => navigate(`/events/${group.event.id}?task=${taskId}`, { state: { returnTo: '/' } })}
                    onAddComment={(taskId) => navigate(`/events/${group.event.id}?task=${taskId}&comment=1`, { state: { returnTo: '/' } })}
                    onRemoveFocus={() => removeFocus.mutate(group.event.id)}
                  />
                ))}
              </div>
            </section>
          )}

          {practices.length > 0 && (
            <section className="focus-section focus-section-practices" aria-label="持续修炼">
              <header className="focus-section-head">
                <h2>持续修炼</h2>
                <span>{practices.length}</span>
              </header>
              <div className="practice-strip-grid">
                {practices.map((group) => (
                  <PracticeFocusTile
                    key={group.event.id}
                    group={group}
                    removing={removeFocus.isPending}
                    onOpenEvent={() => navigate(`/events/${group.event.id}`, { state: { returnTo: '/' } })}
                    onOpenTask={(taskId) => navigate(`/events/${group.event.id}?task=${taskId}`, { state: { returnTo: '/' } })}
                    onRemoveFocus={() => removeFocus.mutate(group.event.id)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {createOpen && (
        <EventFormDialog
          labels={labels}
          onClose={() => setCreateOpen(false)}
          onCreate={(input) => createEvent.mutateAsync(input).then(() => undefined)}
          onCreateLabel={createLabel}
        />
      )}
    </section>
  );
}
