import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';

export function TaskRedirectPage() {
  const { taskId = '' } = useParams();
  const navigate = useNavigate();
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['task-redirect', taskId],
    queryFn: () => api.getTask(taskId),
    enabled: Boolean(taskId),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false
  });

  useEffect(() => {
    if (isFetching || error || !data) return;
    navigate(`/events/${data.task.eventId}?task=${data.task.id}`, {
      replace: true,
      state: { returnTo: '/memory' }
    });
  }, [data, error, isFetching, navigate]);

  if (isLoading || isFetching || (!error && data)) {
    return <section className="page"><div className="empty-state">正在定位任务所属事件...</div></section>;
  }

  return <section className="page">
    <div className="empty-state">
      <h2>无法找到该任务</h2>
      <p>{error instanceof Error ? error.message : '任务可能不存在或已失效'}</p>
      <div className="empty-state-actions">
        <button className="button primary" type="button" onClick={() => void refetch()}>重试</button>
        <button className="button" type="button" onClick={() => navigate('/memory')}>返回主存全景</button>
      </div>
    </div>
  </section>;
}
