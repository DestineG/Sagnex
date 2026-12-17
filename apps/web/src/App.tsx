import { Navigate, Route, Routes } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { api } from './api';
import { Shell } from './components/Shell';
import { ActivePage } from './pages/ActivePage';
import { EventEditorPage } from './pages/EventEditorPage';
import { EventsPage } from './pages/EventsPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { TaskRedirectPage } from './pages/TaskRedirectPage';
import { TimelinePage } from './pages/TimelinePage';

export function App() {
  const [auth, setAuth] = useState<{ authRequired: boolean; authenticated: boolean } | null>(null);
  const [error, setError] = useState('');
  const refreshAuth = () => api.authStatus().then((status) => { setAuth(status); setError(''); }).catch((reason) => setError(reason instanceof Error ? reason.message : '无法连接 API'));
  useEffect(() => {
    void refreshAuth();
    const handleExpired = () => setAuth((current) => current ? { ...current, authenticated: false } : current);
    window.addEventListener('sagnex:auth-expired', handleExpired);
    return () => window.removeEventListener('sagnex:auth-expired', handleExpired);
  }, []);
  if (error) return <main className="auth-page"><section className="auth-panel"><h1>无法连接 Sagnex</h1><p className="auth-copy">{error}</p><button className="button primary" onClick={refreshAuth}>重新连接</button></section></main>;
  if (!auth) return <main className="auth-page"><section className="auth-panel"><p className="auth-copy">正在连接…</p></section></main>;
  if (auth.authRequired && !auth.authenticated) return <LoginPage onAuthenticated={refreshAuth} />;
  return <Routes>
    <Route path="login" element={<LoginPage onAuthenticated={refreshAuth} />} />
    <Route element={<Shell />}>
      <Route index element={<ActivePage />} />
      <Route path="memory" element={<EventsPage />} />
      <Route path="events" element={<Navigate to="/memory" replace />} />
      <Route path="events/:eventId" element={<EventEditorPage />} />
      <Route path="tasks/:taskId" element={<TaskRedirectPage />} />
      <Route path="timeline" element={<TimelinePage />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="labels" element={<Navigate to="/settings?tab=labels" replace />} />
      <Route path="data" element={<Navigate to="/settings?tab=data" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Route>
  </Routes>;
}
