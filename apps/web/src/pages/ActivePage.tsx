import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toBlob } from 'html-to-image';
import { CircleCheck, CirclePlay, Download, PauseCircle, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, downloadBlob, exportStamp, formatDate } from '../api';
import { ActiveFocusGraph } from '../components/ActiveFocusGraph';
import { EventFormDialog } from '../components/EventFormDialog';
import { EventTagSummary } from '../components/EventTagSummary';
import { PriorityBadge } from '../components/PriorityBadge';

export function ActivePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const exportRef = useRef<HTMLDivElement>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const { data: events = [], isLoading } = useQuery({ queryKey: ['events', 'active'], queryFn: () => api.listEvents('?active=true'), refetchOnMount: 'always' });
  const { data: labels = [] } = useQuery({ queryKey: ['labels'], queryFn: api.listLabels });
  const createEvent = useMutation({
    mutationFn: api.createEvent,
    onSuccess: async (event) => {
      await queryClient.invalidateQueries({ queryKey: ['events'] });
      setCreateOpen(false);
      navigate(`/events/${event.id}`, { state: { returnTo: '/' } });
    }
  });
  async function createLabel(name: string) {
    const label = await api.createLabel({ name, color: '#176b4b' });
    await queryClient.invalidateQueries({ queryKey: ['labels'] });
    return label;
  }

  async function exportPage() {
    if (!exportRef.current || events.length === 0) return;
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
      downloadBlob(`sagnex-active-${exportStamp()}.png`, blob);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }

  const runningEvents = events.filter((event) => event.status === 'in_progress');
  const pausedEvents = events.filter((event) => event.status === 'paused');
  const showGroupHeaders = runningEvents.length > 0 && pausedEvents.length > 0;
  const groups = [
    { key: 'in_progress' as const, label: '进行中', items: runningEvents },
    { key: 'paused' as const, label: '已暂停', items: pausedEvents }
  ].filter((group) => group.items.length > 0);

  return <section className="page">
    <header className="page-head active-page-head">
      <h1>活跃事件</h1>
      <div className="head-actions">
        <button className="button" type="button" onClick={exportPage} disabled={events.length === 0 || exporting}><Download />{exporting ? '生成中' : '导出快照'}</button>
        <button className="button primary" type="button" onClick={() => setCreateOpen(true)}><Plus />新建事件</button>
      </div>
    </header>
    {error && <p className="page-error">{error}</p>}
    {isLoading ? <div className="empty-state">正在加载...</div> : events.length === 0 ? <div className="empty-state"><h2>没有活跃事件</h2><button className="button primary" onClick={() => setCreateOpen(true)}><Plus />新建事件</button></div> :
      <div ref={exportRef} className={exporting ? 'active-export exporting' : 'active-export'}>
        <div className="snapshot-heading"><strong>SAGNEX · 活跃事件</strong><span>{new Date().toLocaleString('zh-CN')}</span></div>
        {groups.map((group) => <section className="active-group" key={group.key}>
          {showGroupHeaders && <header className={`active-group-head ${group.key === 'in_progress' ? 'running' : 'paused'}`}>
            {group.key === 'in_progress' ? <CirclePlay /> : <PauseCircle />}
            <h2>{group.label}</h2>
            <span className="active-group-count">{group.items.length}</span>
          </header>}
          <div className="active-grid">
            {group.items.map((event) => <article className={`event-card priority-${event.priority}`} key={event.id}>
              <button className="event-card-open" type="button" aria-label={`打开${event.title}`} onClick={() => navigate(`/events/${event.id}`, { state: { returnTo: '/' } })} />
              <div className="event-card-head">
                <div className="event-card-summary">
                  <div className="event-card-title-row">
                    <h2>{event.title}</h2>
                    <PriorityBadge priority={event.priority} />
                  </div>
                  <p>{event.description || '暂无简介'}</p>
                  <EventTagSummary labels={event.labels} className="event-card-tags" onOpen={() => navigate(`/events/${event.id}`, { state: { returnTo: '/' } })} />
                </div>
                <div className="event-card-progress">
                  <div className="active-task-counts">
                    <span className={event.inProgressTasks === 0 ? 'event-stat running zero' : 'event-stat running'} aria-label={`${event.inProgressTasks} 个进行中任务`}><CirclePlay /><strong>{event.inProgressTasks}</strong></span>
                    <span className={event.pausedTasks === 0 ? 'event-stat paused zero' : 'event-stat paused'} aria-label={`${event.pausedTasks} 个暂停任务`}><PauseCircle /><strong>{event.pausedTasks}</strong></span>
                  </div>
                  <span className="event-completion" aria-label={`完成 ${event.completedTasks} / ${event.totalTasks}`}><CircleCheck /><strong>{event.completedTasks} / {event.totalTasks}</strong></span>
                  <span className="progress"><i style={{ width: `${event.totalTasks ? (event.completedTasks / event.totalTasks) * 100 : 0}%` }} /></span>
                </div>
              </div>
              <ActiveFocusGraph tasks={event.previewTasks} dependencies={event.previewDependencies} focusTaskId={event.previewFocusTaskId} latestComments={event.previewLatestComments} onCanvasClick={() => navigate(`/events/${event.id}`, { state: { returnTo: '/' } })} onTaskClick={(taskId) => navigate(`/events/${event.id}?task=${taskId}`, { state: { returnTo: '/' } })} onAddComment={(taskId) => navigate(`/events/${event.id}?task=${taskId}&comment=1`, { state: { returnTo: '/' } })} />
              <footer className="event-card-foot"><span>最近更新</span><time>{formatDate(event.updatedAt)}</time></footer>
            </article>)}
          </div>
        </section>)}
      </div>}
    {createOpen && <EventFormDialog labels={labels} onClose={() => setCreateOpen(false)} onCreate={(input) => createEvent.mutateAsync(input).then(() => undefined)} onCreateLabel={createLabel} />}
  </section>;
}
