import type { Comment, EventRef, EventSummary, HydratedEventRelation, ReviewDigestResponse, StateChange, TaskMove, TaskRef, TimelineResponse } from '@sagnex/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Award,
  CheckCircle2,
  Compass,
  Flag,
  GitBranch,
  History,
  MessageSquare,
  MoveRight
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  api,
  commentKindText,
  formatDate,
  formatShortDate,
  relationKindText,
  taskStatusText
} from '../api';
import { KindBadge } from '../components/KindBadge';
import { PriorityBadge } from '../components/PriorityBadge';

type TimelineTab = 'review' | 'timeline';
type ReviewRangeDays = 7 | 30 | 90;

interface YearbookEntry {
  key: string;
  date: string;
  monthKey: string;
  kind: 'campaign' | 'comment' | 'move' | 'completion';
  event?: EventSummary;
  comment?: Comment;
  move?: TaskMove;
  stateChange?: StateChange;
  relations?: HydratedEventRelation[];
}

function monthKeyOf(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月`;
}

function isEmptyArchivedShell(event: EventSummary): boolean {
  return event.archivedAt !== null && event.taskCounts.total === 0 && !event.summary?.trim();
}

function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function TimelinePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: TimelineTab = searchParams.get('tab') === 'timeline' ? 'timeline' : 'review';
  const [rangeDays, setRangeDays] = useState<ReviewRangeDays>(7);
  const [onlyHighlights, setOnlyHighlights] = useState(true);

  const reviewWindow = useMemo(() => {
    const until = new Date();
    const since = new Date(until.getTime() - rangeDays * 86_400_000);
    return { since: since.toISOString(), until: until.toISOString() };
  }, [rangeDays]);

  const reviewQuery = useInfiniteQuery({
    queryKey: ['review', rangeDays],
    queryFn: ({ pageParam }) => api.getReview({
      since: reviewWindow.since,
      until: reviewWindow.until,
      limit: 50,
      cursor: pageParam
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    enabled: tab === 'review',
    refetchOnMount: 'always'
  });

  const timelineQuery = useInfiniteQuery({
    queryKey: ['timeline'],
    queryFn: ({ pageParam }) => api.getTimeline({ limit: 50, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.cursor ?? undefined,
    enabled: tab === 'timeline',
    refetchOnMount: 'always'
  });

  const review = useMemo<ReviewDigestResponse | undefined>(() => {
    const pages = reviewQuery.data?.pages;
    if (!pages || pages.length === 0) return undefined;
    const first = pages[0]!;
    const last = pages[pages.length - 1]!;
    return {
      since: first.since,
      until: first.until,
      cursor: last.cursor,
      referencedEvents: dedupeById(pages.flatMap((page) => page.referencedEvents)),
      referencedTasks: dedupeById(pages.flatMap((page) => page.referencedTasks)),
      completedTasks: dedupeById(pages.flatMap((page) => page.completedTasks)),
      comments: dedupeById(pages.flatMap((page) => page.comments)),
      stateChanges: dedupeById(pages.flatMap((page) => page.stateChanges)),
      moves: dedupeById(pages.flatMap((page) => page.moves)),
      readyToArchiveProjects: dedupeById(pages.flatMap((page) => page.readyToArchiveProjects)),
      stalledProjects: dedupeById(pages.flatMap((page) => page.stalledProjects))
    };
  }, [reviewQuery.data]);

  const timeline = useMemo<TimelineResponse | undefined>(() => {
    const pages = timelineQuery.data?.pages;
    if (!pages || pages.length === 0) return undefined;
    const first = pages[0]!;
    const last = pages[pages.length - 1]!;
    return {
      since: first.since,
      until: first.until,
      cursor: last.cursor,
      referencedEvents: dedupeById(pages.flatMap((page) => page.referencedEvents)),
      referencedTasks: dedupeById(pages.flatMap((page) => page.referencedTasks)),
      events: dedupeById(pages.flatMap((page) => page.events)),
      comments: dedupeById(pages.flatMap((page) => page.comments)),
      stateChanges: dedupeById(pages.flatMap((page) => page.stateChanges)),
      moves: dedupeById(pages.flatMap((page) => page.moves)),
      relations: dedupeById(pages.flatMap((page) => page.relations))
    };
  }, [timelineQuery.data]);

  function switchTab(next: TimelineTab) {
    setSearchParams({ tab: next });
  }

  // Review reference maps
  const reviewEventMap = useMemo(() => {
    const map = new Map<string, Pick<EventRef, 'id' | 'title' | 'kind'>>();
    for (const ref of review?.referencedEvents ?? []) map.set(ref.id, ref);
    for (const ev of review?.stalledProjects ?? []) map.set(ev.id, ev);
    for (const ev of review?.readyToArchiveProjects ?? []) map.set(ev.id, ev);
    return map;
  }, [review]);

  const reviewTaskMap = useMemo(() => {
    const map = new Map<string, Pick<TaskRef, 'id' | 'eventId' | 'title' | 'status'>>();
    for (const ref of review?.referencedTasks ?? []) map.set(ref.id, ref);
    for (const t of review?.completedTasks ?? []) map.set(t.id, t);
    return map;
  }, [review]);

  const reviewHighlights = useMemo(
    () => (review?.comments ?? []).filter((c) => c.kind === 'decision' || c.kind === 'milestone'),
    [review]
  );

  // Timeline reference maps and chronological grouping
  const timelineEventMap = useMemo(() => {
    const map = new Map<string, Pick<EventRef, 'id' | 'title' | 'kind'>>();
    for (const ref of timeline?.referencedEvents ?? []) map.set(ref.id, ref);
    for (const ev of timeline?.events ?? []) map.set(ev.id, ev);
    return map;
  }, [timeline]);

  const timelineTaskMap = useMemo(() => {
    const map = new Map<string, Pick<TaskRef, 'id' | 'eventId' | 'title' | 'status'>>();
    for (const ref of timeline?.referencedTasks ?? []) map.set(ref.id, ref);
    return map;
  }, [timeline]);

  const relationsBySourceEvent = useMemo(() => {
    const map = new Map<string, HydratedEventRelation[]>();
    for (const rel of timeline?.relations ?? []) {
      map.set(rel.sourceEventId, [...(map.get(rel.sourceEventId) ?? []), rel]);
    }
    return map;
  }, [timeline]);

  const timelineGroups = useMemo(() => {
    if (!timeline) return [] as Array<{ month: string; entries: YearbookEntry[] }>;
    const entries: YearbookEntry[] = [];

    for (const event of timeline.events) {
      if (isEmptyArchivedShell(event)) continue;
      const isCampaignAnchor = event.kind === 'project' && (event.archivedAt !== null || Boolean(event.summary?.trim()));
      const hasSummary = Boolean(event.summary?.trim());
      if (onlyHighlights && !isCampaignAnchor && !hasSummary) continue;
      const date = event.archivedAt ?? event.updatedAt;
      entries.push({
        key: `event-${event.id}`,
        date,
        monthKey: monthKeyOf(date),
        kind: 'campaign',
        event,
        relations: relationsBySourceEvent.get(event.id) ?? []
      });
    }

    for (const comment of timeline.comments) {
      if (onlyHighlights && comment.kind === 'note') continue;
      entries.push({
        key: `comment-${comment.id}`,
        date: comment.createdAt,
        monthKey: monthKeyOf(comment.createdAt),
        kind: 'comment',
        comment
      });
    }

    if (!onlyHighlights) {
      for (const change of timeline.stateChanges) {
        if (change.toStatus !== 'completed') continue;
        entries.push({
          key: `change-${change.id}`,
          date: change.changedAt,
          monthKey: monthKeyOf(change.changedAt),
          kind: 'completion',
          stateChange: change
        });
      }
      for (const move of timeline.moves) {
        entries.push({
          key: `move-${move.id}`,
          date: move.movedAt,
          monthKey: monthKeyOf(move.movedAt),
          kind: 'move',
          move
        });
      }
    }

    entries.sort((a, b) => b.date.localeCompare(a.date));
    const grouped = new Map<string, YearbookEntry[]>();
    for (const entry of entries) {
      grouped.set(entry.monthKey, [...(grouped.get(entry.monthKey) ?? []), entry]);
    }
    return Array.from(grouped.entries()).map(([month, list]) => ({ month, entries: list }));
  }, [onlyHighlights, relationsBySourceEvent, timeline]);

  const resolveCommentTarget = (
    comment: Comment,
    eventMap: Map<string, Pick<EventRef, 'id' | 'title' | 'kind'>>,
    taskMap: Map<string, Pick<TaskRef, 'id' | 'eventId' | 'title' | 'status'>>
  ) => {
    if (comment.taskId) {
      const task = taskMap.get(comment.taskId);
      const eventId = task?.eventId ?? comment.eventIdAtRecord;
      const event = eventId ? eventMap.get(eventId) : undefined;
      return {
        label: task ? `${event ? `${event.title} · ` : ''}${task.title}` : `任务 ${comment.taskId.slice(0, 8)}`,
        href: eventId ? `/events/${eventId}?task=${comment.taskId}` : `/tasks/${comment.taskId}`
      };
    }
    const event = comment.eventId ? eventMap.get(comment.eventId) : undefined;
    return {
      label: event ? event.title : `事件 ${(comment.eventId ?? '').slice(0, 8)}`,
      href: comment.eventId ? `/events/${comment.eventId}` : '/memory'
    };
  };

  return (
    <section className="page timeline-page">
      <header className="page-head">
        <div>
          <h1>演进复盘</h1>
          <p>{tab === 'review' ? '回顾阶段产出、关键决策与卡滞战役' : '跨年人生轨迹、结项沉淀与演进脉络'}</p>
        </div>
        <div className="segmented" role="tablist" aria-label="演进复盘视图">
          <button type="button" role="tab" aria-selected={tab === 'review'} className={tab === 'review' ? 'selected' : ''} onClick={() => switchTab('review')}>
            <History />周期复盘
          </button>
          <button type="button" role="tab" aria-selected={tab === 'timeline'} className={tab === 'timeline' ? 'selected' : ''} onClick={() => switchTab('timeline')}>
            <Compass />人生时间轴
          </button>
        </div>
      </header>

      {tab === 'review' ? (
        <div className="timeline-body">
          <div className="review-toolbar">
            <div className="segmented" role="group" aria-label="复盘时间窗口">
              {([7, 30, 90] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  className={rangeDays === days ? 'selected' : ''}
                  aria-pressed={rangeDays === days}
                  onClick={() => setRangeDays(days)}
                >
                  近 {days} 天
                </button>
              ))}
            </div>
            {review && (
              <span className="muted review-window-label">
                {formatShortDate(review.since)} — {formatShortDate(review.until)}
              </span>
            )}
          </div>

          {reviewQuery.error && review && (
            <div className="inline-retry-banner" role="alert">
              <span>{reviewQuery.error instanceof Error ? reviewQuery.error.message : '加载更多复盘失败'}</span>
              <button type="button" className="button small" onClick={() => void reviewQuery.refetch()}>重试</button>
            </div>
          )}

          {reviewQuery.isLoading ? (
            <div className="empty-state">正在汇总周期复盘...</div>
          ) : reviewQuery.error && !review ? (
            <div className="empty-state" role="alert">
              <h2>无法加载周期复盘</h2>
              <p>{reviewQuery.error instanceof Error ? reviewQuery.error.message : '加载复盘失败'}</p>
              <button type="button" className="button primary" onClick={() => void reviewQuery.refetch()}>
                重新加载
              </button>
            </div>
          ) : !review ? null : (
            <>
              <div className="review-kpi-grid">
                <div className="review-kpi-card">
                  <span>完成任务</span>
                  <strong>{review.completedTasks.length}</strong>
                </div>
                <div className="review-kpi-card highlight">
                  <span>决策与里程碑</span>
                  <strong>{reviewHighlights.length}</strong>
                </div>
                <div className="review-kpi-card">
                  <span>新增记录</span>
                  <strong>{review.comments.length}</strong>
                </div>
                <div className="review-kpi-card">
                  <span>结构迁移</span>
                  <strong>{review.moves.length}</strong>
                </div>
              </div>

              {(review.readyToArchiveProjects.length > 0 || review.stalledProjects.length > 0) && (
                <section className="review-diagnostics" aria-label="战役健康诊断">
                  {review.readyToArchiveProjects.length > 0 && (
                    <div className="diagnostic-card ready-archive">
                      <header><Archive /><strong>已完成待归档战役（{review.readyToArchiveProjects.length}）</strong></header>
                      <p>以下战役任务已全部完成，建议补写结项复盘总结后归档进人生时间轴。</p>
                      <div className="diagnostic-list">
                        {review.readyToArchiveProjects.map((ev) => (
                          <button key={ev.id} type="button" onClick={() => navigate(`/events/${ev.id}`, { state: { returnTo: '/timeline' } })}>
                            <span>{ev.title}</span>
                            <PriorityBadge priority={ev.priority} />
                            <ArrowRight />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {review.stalledProjects.length > 0 && (
                    <div className="diagnostic-card stalled">
                      <header><AlertTriangle /><strong>待推进 / 卡滞战役（{review.stalledProjects.length}）</strong></header>
                      <p>已有历史进展但当前无进行中任务，请决定下一步推进动作或显式暂停。</p>
                      <div className="diagnostic-list">
                        {review.stalledProjects.map((ev) => (
                          <button key={ev.id} type="button" onClick={() => navigate(`/events/${ev.id}`, { state: { returnTo: '/timeline' } })}>
                            <span>{ev.title}</span>
                            <span className="muted">{ev.taskCounts.completed} / {ev.taskCounts.total}</span>
                            <ArrowRight />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {reviewHighlights.length > 0 && (
                <section className="review-section" aria-label="本周期决策与里程碑">
                  <h2><Award />关键决策与里程碑</h2>
                  <div className="highlight-list">
                    {reviewHighlights.map((comment) => {
                      const target = resolveCommentTarget(comment, reviewEventMap, reviewTaskMap);
                      return (
                        <article key={comment.id} className={`highlight-item kind-${comment.kind}`}>
                          <header>
                            <span className={`comment-kind-tag kind-${comment.kind}`}>{commentKindText[comment.kind]}</span>
                            <button type="button" className="inline-link" onClick={() => navigate(target.href)}>{target.label}</button>
                            <time>{formatDate(comment.createdAt)}</time>
                          </header>
                          <p>{comment.content}</p>
                        </article>
                      );
                    })}
                  </div>
                </section>
              )}

              <section className="review-section" aria-label="本周期完成任务">
                <h2><CheckCircle2 />完成项（{review.completedTasks.length}）</h2>
                {review.completedTasks.length === 0 ? (
                  <p className="review-empty">该周期内尚无新完成任务。</p>
                ) : (
                  <ul className="review-item-list">
                    {review.completedTasks.map((task) => {
                      const ev = reviewEventMap.get(task.eventId);
                      return (
                        <li key={task.id}>
                          <button type="button" onClick={() => navigate(`/events/${task.eventId}?task=${task.id}`)}>
                            <CheckCircle2 className="task-dot completed" />
                            <strong>{task.title}</strong>
                            {ev && <span className="review-event-pill">{ev.title}</span>}
                            <time>{formatDate(task.statusChangedAt)}</time>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {review.comments.length > 0 && (
                <section className="review-section" aria-label="本周期进展记录">
                  <h2><MessageSquare />全部记录（{review.comments.length}）</h2>
                  <ul className="review-comment-list">
                    {review.comments.map((comment) => {
                      const target = resolveCommentTarget(comment, reviewEventMap, reviewTaskMap);
                      return (
                        <li key={comment.id}>
                          <div className="review-comment-meta">
                            <span className={`comment-kind-tag kind-${comment.kind}`}>{commentKindText[comment.kind]}</span>
                            <button type="button" className="inline-link" onClick={() => navigate(target.href)}>{target.label}</button>
                            <time>{formatDate(comment.createdAt)}</time>
                          </div>
                          <p>{comment.content}</p>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {review.moves.length > 0 && (
                <section className="review-section" aria-label="本周期任务迁移">
                  <h2><MoveRight />结构整理与任务迁移（{review.moves.length}）</h2>
                  <ul className="review-move-list">
                    {review.moves.map((move) => {
                      const task = reviewTaskMap.get(move.taskId);
                      const fromEv = reviewEventMap.get(move.fromEventId);
                      const toEv = reviewEventMap.get(move.toEventId);
                      return (
                        <li key={move.id}>
                          <button type="button" className="inline-link" onClick={() => navigate(`/tasks/${move.taskId}`)}>
                            {task?.title ?? move.taskId.slice(0, 8)}
                          </button>
                          <span className="muted">从</span>
                          <span>{fromEv?.title ?? move.fromEventId.slice(0, 8)}</span>
                          <ArrowRight />
                          <span>{toEv?.title ?? move.toEventId.slice(0, 8)}</span>
                          <time>{formatDate(move.movedAt)}</time>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {reviewQuery.hasNextPage && (
                <div className="load-more-row">
                  <button
                    type="button"
                    className="button"
                    disabled={reviewQuery.isFetchingNextPage}
                    onClick={() => void reviewQuery.fetchNextPage()}
                  >
                    {reviewQuery.isFetchingNextPage ? '加载中...' : '加载更多复盘记录'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="timeline-body">
          <div className="review-toolbar">
            <button
              type="button"
              className={onlyHighlights ? 'filter-chip selected' : 'filter-chip'}
              aria-pressed={onlyHighlights}
              onClick={() => setOnlyHighlights((v) => !v)}
            >
              仅高亮年鉴（结项总结 + 决策/里程碑）
            </button>
          </div>

          {timelineQuery.error && timeline && (
            <div className="inline-retry-banner" role="alert">
              <span>{timelineQuery.error instanceof Error ? timelineQuery.error.message : '加载更多时间轴失败'}</span>
              <button type="button" className="button small" onClick={() => void timelineQuery.refetch()}>重试</button>
            </div>
          )}

          {timelineQuery.isLoading ? (
            <div className="empty-state">正在加载人生时间轴...</div>
          ) : timelineQuery.error && !timeline ? (
            <div className="empty-state" role="alert">
              <h2>无法加载人生时间轴</h2>
              <p>{timelineQuery.error instanceof Error ? timelineQuery.error.message : '加载时间轴失败'}</p>
              <button type="button" className="button primary" onClick={() => void timelineQuery.refetch()}>
                重新加载
              </button>
            </div>
          ) : timelineGroups.length === 0 ? (
            <div className="empty-state">
              <h2>尚无高光演进记录</h2>
              <p>为已完结的战役补充复盘总结，或在推进过程中标记「决策 / 里程碑」，这里会自动沉淀为你的人生年鉴。</p>
              {timelineQuery.hasNextPage && (
                <div className="empty-state-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={timelineQuery.isFetchingNextPage}
                    onClick={() => void timelineQuery.fetchNextPage()}
                  >
                    {timelineQuery.isFetchingNextPage ? '加载中...' : '加载更早记录'}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="yearbook-stream">
              {timelineGroups.map((group) => (
                <section key={group.month} className="yearbook-month">
                  <h2 className="yearbook-month-heading">{group.month}</h2>
                  <div className="yearbook-entries">
                    {group.entries.map((entry) => {
                      if (entry.kind === 'campaign' && entry.event) {
                        const ev = entry.event;
                        return (
                          <article key={entry.key} className="yearbook-card campaign">
                            <header>
                              <button type="button" className="yearbook-title" onClick={() => navigate(`/events/${ev.id}`)}>
                                <Flag />
                                <strong>{ev.title}</strong>
                              </button>
                              <KindBadge kind={ev.kind} showProject />
                              {ev.archivedAt && <span className="status-badge status-archived">已结项归档</span>}
                              <span className="muted">{ev.taskCounts.completed} / {ev.taskCounts.total}</span>
                              <time>{formatShortDate(entry.date)}</time>
                            </header>
                            {ev.summary && <p className="yearbook-summary">{ev.summary}</p>}
                            {entry.relations && entry.relations.length > 0 && (
                              <div className="yearbook-relations">
                                {entry.relations.map((rel) => {
                                  const targetText = rel.targetTask
                                    ? `${rel.targetTask.eventTitle} · ${rel.targetTask.title}`
                                    : rel.targetEvent?.title ?? '';
                                  const targetHref = rel.targetTask
                                    ? `/events/${rel.targetTask.eventId}?task=${rel.targetTask.id}`
                                    : rel.targetEvent
                                      ? `/events/${rel.targetEvent.id}`
                                      : '/memory';
                                  return (
                                    <button key={rel.id} type="button" className="relation-pill" onClick={() => navigate(targetHref)}>
                                      <GitBranch />
                                      <span>{relationKindText[rel.kind]}：{targetText}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </article>
                        );
                      }

                      if (entry.kind === 'comment' && entry.comment) {
                        const target = resolveCommentTarget(entry.comment, timelineEventMap, timelineTaskMap);
                        return (
                          <article key={entry.key} className={`yearbook-card comment kind-${entry.comment.kind}`}>
                            <header>
                              <span className={`comment-kind-tag kind-${entry.comment.kind}`}>{commentKindText[entry.comment.kind]}</span>
                              <button type="button" className="inline-link" onClick={() => navigate(target.href)}>{target.label}</button>
                              <time>{formatShortDate(entry.date)}</time>
                            </header>
                            <p>{entry.comment.content}</p>
                          </article>
                        );
                      }

                      if (entry.kind === 'completion' && entry.stateChange) {
                        const task = timelineTaskMap.get(entry.stateChange.taskId);
                        const evId = task?.eventId ?? entry.stateChange.eventIdAtRecord;
                        const ev = evId ? timelineEventMap.get(evId) : undefined;
                        return (
                          <article key={entry.key} className="yearbook-card compact">
                            <CheckCircle2 className="task-dot completed" />
                            <button type="button" className="inline-link" onClick={() => navigate(evId ? `/events/${evId}?task=${entry.stateChange!.taskId}` : `/tasks/${entry.stateChange!.taskId}`)}>
                              {task?.title ?? entry.stateChange.taskId.slice(0, 8)}
                            </button>
                            <span className="muted">{taskStatusText[entry.stateChange.fromStatus]} → 已完成</span>
                            {ev && <span className="review-event-pill">{ev.title}</span>}
                            <time>{formatShortDate(entry.date)}</time>
                          </article>
                        );
                      }

                      if (entry.kind === 'move' && entry.move) {
                        const task = timelineTaskMap.get(entry.move.taskId);
                        const fromEv = timelineEventMap.get(entry.move.fromEventId);
                        const toEv = timelineEventMap.get(entry.move.toEventId);
                        return (
                          <article key={entry.key} className="yearbook-card compact">
                            <MoveRight />
                            <button type="button" className="inline-link" onClick={() => navigate(`/tasks/${entry.move!.taskId}`)}>
                              {task?.title ?? entry.move.taskId.slice(0, 8)}
                            </button>
                            <span className="muted">迁自 {fromEv?.title ?? entry.move.fromEventId.slice(0, 8)} → {toEv?.title ?? entry.move.toEventId.slice(0, 8)}</span>
                            <time>{formatShortDate(entry.date)}</time>
                          </article>
                        );
                      }

                      return null;
                    })}
                  </div>
                </section>
              ))}
              </div>
              {timelineQuery.hasNextPage && (
                <div className="load-more-row">
                  <button
                    type="button"
                    className="button"
                    disabled={timelineQuery.isFetchingNextPage}
                    onClick={() => void timelineQuery.fetchNextPage()}
                  >
                    {timelineQuery.isFetchingNextPage ? '加载中...' : '加载更早记录'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
