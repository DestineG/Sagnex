import { useQuery } from '@tanstack/react-query';
import { Compass, Crosshair, History, LogOut, Settings } from 'lucide-react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';

const links = [
  { to: '/', label: '聚焦工作台', icon: Crosshair, end: true, matchPrefixes: [] as string[] },
  { to: '/memory', label: '主存全景', icon: Compass, end: false, matchPrefixes: ['/events'] },
  { to: '/timeline', label: '演进复盘', icon: History, end: false, matchPrefixes: [] as string[] },
  { to: '/settings', label: '系统设置', icon: Settings, end: false, matchPrefixes: ['/labels', '/data'] }
];

export function Shell() {
  const state = useQuery({queryKey:['auto-backup-status'],queryFn:api.getAutoBackupStatus,staleTime:300000,retry:false}).data?.webdav?.state;
  const reminder = state === 'failed' ? '云端备份失败' : state === 'paused_no_password' ? '云端备份暂停，请补填密码' : null;
  const navigate = useNavigate();
  const location = useLocation();
  async function logout() {
    await api.logout();
    navigate('/login', { replace: true });
    window.location.reload();
  }
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><img src="/sagnex-mark.svg" alt="" /><span>SAGNEX</span></div>
      <nav aria-label="主导航">
        {links.map(({ to, label, icon: Icon, end, matchPrefixes }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) => {
              const matched = isActive || matchPrefixes.some((prefix) => location.pathname === prefix || location.pathname.startsWith(`${prefix}/`));
              return matched ? 'nav-link active' : 'nav-link';
            }}
          >
            <Icon />
            <span>{label}</span>
            {to === '/settings' && reminder && <i className="backup-reminder" role="status" aria-label={reminder} title={reminder} />}
          </NavLink>
        ))}
      </nav>
      <button className="nav-link nav-logout" type="button" onClick={() => void logout()}><LogOut /><span>退出登录</span></button>
    </aside>
    <main className="main-content"><Outlet /></main>
  </div>;
}
