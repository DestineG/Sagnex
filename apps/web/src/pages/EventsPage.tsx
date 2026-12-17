import type { EventKind, EventPriority, EventSummary } from '@sagnex/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  Copy,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Search,
  Trash2
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  api,
  formatDate,
  getEventStatusLabel,
  taskStatusText
} from '../api';
import { CopyEventDialog } from '../components/CopyEventDialog';
import { Dialog } from '../components/Dialog';
import { EventFormDialog } from '../components/EventFormDialog';
import { EventTagSummary } from '../components/EventTagSummary';
import { KindBadge } from '../components/KindBadge';
import { LabelPicker } from '../components/LabelPicker';
import { PriorityBadge } from '../components/PriorityBadge';
import { StatusOverviewGraph } from '../components/StatusOverviewGraph';

type MemoryTab = 'all' | EventKind | 'archived';
type PriorityFilter = 'all' | EventPriority;

const MEMORY_TABS: ReadonlyArray<{ value: MemoryTab; label: string }> = [
  { value: 'project', label: '阶段战役' },
  { value: 'domain', label: '能力领域' },
  { value: 'practice', label: '持续修炼' },
  { value: 'collection', label: '清单收纳' },
  { value: 'archived', label: '历史归档' },
  { value: 'all', label: '全部' }
];

function parseInitialTab(raw: string | null): MemoryTab {
  if (raw === 'project' || raw === 'domain' || raw === 'practice' || raw === 'collection' || raw === 'archived' || raw === 'all') {
    return raw;
  }
  return 'all';
}

function EventTileBody({ event, onTaskClick }: { event: EventSummary; onTaskClick: (taskId: string) => void }) {
  if (event.kind === 'project') {
    return (
      <>
        {event.archivedAt && event.summary && (
          <p className="event-tile-summary-note" title={event.summary}>
            <strong>结项复盘：</strong>{event.summary}
          </p>
        )}
        <StatusOverviewGraph
          tasks={event.previewTasks}
          dependencies={event.previewDependencies}
          onTaskClick={onTaskClick}
        />
      </>
    );
  }

  if (event.kind === 'domain') {
    return (
      <StatusOverviewGraph
        tasks={event.previewTasks}
        dependencies={event.previewDependencies}
        onTaskClick={onTaskClick}
      />
    );
  }

  if (event.kind === 'practice') {
    const liveTasks = event.previewTasks.filter((t) => t.archivedAt == null);
    const latestComment = event.previewLatestComments[0];
    return (
      <div className="event-tile-compact-body practice-body">
        {liveTasks.length > 0 ? (
          <div className="tile-pill-list">
            {liveTasks.slice(0, 4).map((task) => (
              <button
                key={task.id}
                type="button"
                className={`tile-task-pill status-${task.status}`}
                onClick={(e) => { e.stopPropagation(); onTaskClick(task.id); }}
              >
                {task.title}
              </button>
            ))}
            {liveTasks.length > 4 && <span className="tile-more-count">+{liveTasks.length - 4}</span>}
          </div>
        ) : (
          <p className="muted">暂无修炼项</p>
        )}
        {latestComment && (
          <p className="tile-latest-note">
            <time>{formatDate(latestComment.createdAt)}</time>
            <span>{latestComment.content}</span>
          </p>
        )}
      </div>
    );
  }

  // collection
  const pendingTasks = event.previewTasks.filter((t) => t.archivedAt == null && t.status !== 'completed');
  return (
    <div className="event-tile-compact-body collection-body">
      {pendingTasks.length === 0 ? (
        <p className="muted">当前无待处理事项</p>
      ) : (
        <ul className="tile-pending-list">
          {pendingTasks.slice(0, 3).map((task) => (
            <li key={task.id}>
              <button
                type="button"
                className="tile-pending-item"
                onClick={(e) => { e.stopPropagation(); onTaskClick(task.id); }}
              >
                <span className={`mini-dot status-${task.status}`} aria-label={taskStatusText[task.status]} />
                <span>{task.title}</span>
              </button>
            </li>
          ))}
          {pendingTasks.length > 3 && <li className="tile-more-count">还有 {pendingTasks.length - 3} 项待处理…</li>}
        </ul>
      )}
    </div>
  );
}

export function EventsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseInitialTab(searchParams.get('kind'));
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState<PriorityFilter>('all');
  const [labelId, setLabelId] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [focusedOnly, setFocusedOnly] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [copyTarget, setCopyTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState('');

  const trimmedSearch = search.trim();
  const eventsQuery = useInfiniteQuery({
    queryKey: ['events', 'memory', tab, priority, labelId, activeOnly, focusedOnly, trimmedSearch],
    queryFn: ({ pageParam }) => api.listEvents({
      archived: tab === 'archived',
      kind: tab !== 'all' && tab !== 'archived' ? tab : undefined,
      priority: priority === 'all' ? undefined : priority,
      labelId: labelId || undefined,
      active: tab !== 'archived' && activeOnly ? true : undefined,
      focused: tab !== 'archived' && focusedOnly ? true : undefined,
      search: trimmedSearch || undefined,
      preview: true,
      limit: 50,
      cursor: pageParam
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    refetchOnMount: 'always'
  });
  const { data: labels = [] } = useQuery({ queryKey: ['labels'], queryFn: api.listLabels });

  const events = useMemo(() => {
    const seen = new Set<string>();
    const list: EventSummary[] = [];
    for (const page of eventsQuery.data?.pages ?? []) {
      for (const event of page.events) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        list.push(event);
      }
    }
    return list;
  }, [eventsQuery.data]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['focus'] }),
      queryClient.invalidateQueries({ queryKey: ['review'] }),
      queryClient.invalidateQueries({ queryKey: ['timeline'] })
    ]);
  };

  const createEvent = useMutation({
    mutationFn: api.createEvent,
    onSuccess: async (event) => {
      await refresh();
      setCreateOpen(false);
      navigate(`/events/${event.id}`, { state: { returnTo: '/memory' } });
    }
  });
  const copyEvent = useMutation({
    mutationFn: ({ id, input }: { id: string; input: Parameters<typeof api.copyEvent>[1] }) => api.copyEvent(id, input),
    onSuccess: async (event) => {
      await refresh();
      setCopyTarget(null);
      navigate(`/events/${event.id}`, { state: { returnTo: '/memory' } });
    }
  });
  const archiveEvent = useMutation({
    mutationFn: (id: string) => api.archiveEvent(id),
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '归档失败')
  });
  const restoreEvent = useMutation({
    mutationFn: (id: string) => api.restoreEvent(id),
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '恢复失败')
  });
  const deleteEvent = useMutation({
    mutationFn: api.deleteEvent,
    onSuccess: async () => { setDeleteTarget(null); await refresh(); },
    onError: (cause) => setError(cause instanceof Error ? cause.message : '删除失败')
  });
  const toggleFocus = useMutation({
    mutationFn: async (event: EventSummary) => {
      if (event.isFocused) {
        await api.removeFocus({ eventId: event.id, scope: 'all' });
      } else {
        await api.setFocus({ target: { type: 'event', eventId: event.id }, focused: true });
      }
    },
    onSuccess: refresh,
    onError: (cause) => setError(cause instanceof Error ? cause.message : '切换关注状态失败')
  });

  async function createLabel(name: string) {
    const label = await api.createLabel({ name, color: '#176b4b' });
    await queryClient.invalidateQueries({ queryKey: ['labels'] });
    return label;
  }

  function selectTab(next: MemoryTab) {
    if (next === 'all') {
      setSearchParams({});
    } else {
      setSearchParams({ kind: next });
    }
  }

  const defaultCreateKind: EventKind = tab === 'project' || tab === 'domain' || tab === 'practice' || tab === 'collection' ? tab : 'project';

  return (
    <section className="page memory-page">
      <header className="page-head">
        <div>
          <h1>主存全景</h1>
          <p>
            {tab === 'archived'
              ? `已加载历史归档 ${events.length} 项${eventsQuery.hasNextPage ? '（还有更多）' : ''}`
              : `已加载 ${events.length} 个主存容器${eventsQuery.hasNextPage ? '（还有更多）' : ''}`}
          </p>
        </div>
        <button className="button primary" type="button" onClick={() => setCreateOpen(true)}>
          <Plus />新建事件
        </button>
      </header>

      {error && <p className="page-error">{error}</p>}

      <div className="memory-kind-bar">
        <div className="segmented memory-kind-tabs" role="tablist" aria-label="主存类型分类">
          {MEMORY_TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={tab === item.value}
              className={tab === item.value ? 'selected' : ''}
              onClick={() => selectTab(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="filter-bar">
        <label className="search-box">
          <Search />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索标题、简介、复盘或标签" />
        </label>
        <select className="priority-filter-select" aria-label="优先级筛选" value={priority} onChange={(event) => setPriority(event.target.value as PriorityFilter)}>
          <option value="all">全部优先级</option>
          <option value="high">高优先级</option>
          <option value="medium">中优先级</option>
          <option value="low">低优先级</option>
        </select>
        <div className="filter-label-picker">
          <LabelPicker labels={labels} selectedIds={labelId ? [labelId] : []} onChange={(ids) => setLabelId(ids.at(-1) ?? '')} ariaLabel="标签筛选" placeholder="全部标签" />
        </div>
        {tab !== 'archived' && (
          <div className="filter-toggle-chips">
            <button
              type="button"
              className={activeOnly ? 'filter-chip selected' : 'filter-chip'}
              aria-pressed={activeOnly}
              onClick={() => setActiveOnly((v) => !v)}
            >
              仅活跃
            </button>
            <button
              type="button"
              className={focusedOnly ? 'filter-chip selected' : 'filter-chip'}
              aria-pressed={focusedOnly}
              onClick={() => setFocusedOnly((v) => !v)}
            >
              仅已关注
            </button>
          </div>
        )}
      </div>

      {eventsQuery.isLoading ? (
        <div className="empty-state">正在加载主存全景...</div>
      ) : eventsQuery.error && events.length === 0 ? (
        <div className="empty-state" role="alert">
          <h2>无法加载主存全景</h2>
          <p>{eventsQuery.error instanceof Error ? eventsQuery.error.message : '加载事件列表失败'}</p>
          <button className="button primary" type="button" onClick={() => void eventsQuery.refetch()}>
            重新加载
          </button>
        </div>
      ) : events.length === 0 ? (
        <div className="empty-state">没有符合条件的事件</div>
      ) : (
        <>
          {eventsQuery.error && (
            <div className="inline-retry-banner" role="alert">
              <span>{eventsQuery.error instanceof Error ? eventsQuery.error.message : '加载更多失败'}</span>
              <button className="button small" type="button" onClick={() => void eventsQuery.refetch()}>重试</button>
            </div>
          )}
          <div className="event-tile-grid">
            {events.map((event) => {
              const statusInfo = getEventStatusLabel(event);
              const completed = event.taskCounts.completed;
              const total = event.taskCounts.total;
              const pending = total - completed;
              return (
                <article
                  className={`event-tile kind-${event.kind} priority-${event.priority}${event.isFocused ? ' is-focused' : ''}`}
                  key={event.id}
                  tabIndex={0}
                  onClick={() => navigate(`/events/${event.id}`, { state: { returnTo: '/memory' } })}
                  onKeyDown={(keyEvent) => {
                    if (keyEvent.key === 'Enter' && keyEvent.target === keyEvent.currentTarget) {
                      navigate(`/events/${event.id}`, { state: { returnTo: '/memory' } });
                    }
                  }}
                >
                  <header className="event-tile-head">
                    <div className="event-tile-title-row">
                      <strong>{event.title}</strong>
                      <KindBadge kind={event.kind} />
                      <PriorityBadge priority={event.priority} />
                    </div>
                    <div className="event-tile-head-right">
                      {!event.archivedAt && (
                        <button
                          type="button"
                          className={event.isFocused ? 'tile-pin-btn active' : 'tile-pin-btn'}
                          aria-label={event.isFocused ? `移出关注：${event.title}` : `加入关注：${event.title}`}
                          title={event.isFocused ? '移出关注' : '加入关注'}
                          disabled={toggleFocus.isPending}
                          onClick={(click) => { click.stopPropagation(); toggleFocus.mutate(event); }}
                        >
                          {event.isFocused ? <PinOff /> : <Pin />}
                        </button>
                      )}
                      <span className={`status-badge ${statusInfo.toneClass}`}>{statusInfo.label}</span>
                    </div>
                  </header>
                  <p className="event-tile-description">{event.description || '暂无简介'}</p>
                  <EventTagSummary labels={event.labels} className="event-tile-tags" />
                  <EventTileBody
                    event={event}
                    onTaskClick={(taskId) => navigate(`/events/${event.id}?task=${taskId}`, { state: { returnTo: '/memory' } })}
                  />
                  <footer className="event-tile-foot">
                    {event.kind === 'project' ? (
                      <>
                        <span>{completed} / {total}</span>
                        <span className="progress"><i style={{ width: `${total ? (completed / total) * 100 : 0}%` }} /></span>
                      </>
                    ) : event.kind === 'domain' ? (
                      <span>已掌握 {completed} · 单元 {total}</span>
                    ) : event.kind === 'collection' ? (
                      <span>待处理 {pending}</span>
                    ) : (
                      <span>轨道 {total}</span>
                    )}
                    <time>{formatDate(event.updatedAt)}</time>
                    <details className="event-actions-menu" onClick={(click) => click.stopPropagation()}>
                      <summary role="button" aria-label="事件操作" title="事件操作"><MoreHorizontal /></summary>
                      <div className="event-actions-popover">
                        {!event.archivedAt && (
                          <button type="button" onClick={() => toggleFocus.mutate(event)}>
                            {event.isFocused ? <><PinOff />移出关注</> : <><Pin />加入关注</>}
                          </button>
                        )}
                        <button type="button" onClick={() => setCopyTarget({ id: event.id, title: event.title })}><Copy />复制事件</button>
                        {event.archivedAt ? (
                          <>
                            <button type="button" onClick={() => restoreEvent.mutate(event.id)}><ArchiveRestore />恢复事件</button>
                            <button className="danger" type="button" onClick={() => setDeleteTarget({ id: event.id, title: event.title })}><Trash2 />永久删除</button>
                          </>
                        ) : (
                          <button type="button" onClick={() => archiveEvent.mutate(event.id)}><Archive />归档事件</button>
                        )}
                      </div>
                    </details>
                  </footer>
                </article>
              );
            })}
          </div>
          {eventsQuery.hasNextPage && (
            <div className="load-more-row">
              <button
                type="button"
                className="button"
                disabled={eventsQuery.isFetchingNextPage}
                onClick={() => void eventsQuery.fetchNextPage()}
              >
                {eventsQuery.isFetchingNextPage ? '加载中...' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}

      {createOpen && (
        <EventFormDialog
          labels={labels}
          defaultKind={defaultCreateKind}
          onClose={() => setCreateOpen(false)}
          onCreate={(input) => createEvent.mutateAsync(input).then(() => undefined)}
          onCreateLabel={createLabel}
        />
      )}
      {copyTarget && (
        <CopyEventDialog
          sourceTitle={copyTarget.title}
          onClose={() => setCopyTarget(null)}
          onCopy={(input) => copyEvent.mutateAsync({ id: copyTarget.id, input }).then(() => undefined)}
        />
      )}
      {deleteTarget && (
        <Dialog
          title="永久删除事件"
          onClose={() => setDeleteTarget(null)}
          onSubmit={(event) => { event.preventDefault(); deleteEvent.mutate(deleteTarget.id); }}
          submitLabel="永久删除"
          destructive
          busy={deleteEvent.isPending}
        >
          <p>“{deleteTarget.title}”及其任务和历史记录将永久删除，无法恢复。</p>
        </Dialog>
      )}
    </section>
  );
}
