import type { AutoBackupStatus } from '@sagnex/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cloud, CloudUpload, Database, Download, FileClock, FileUp, Play, RefreshCw, Save, Server, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, downloadJson, exportStamp, formatDate, type WebDavBackupEntry } from '../api';
import { Dialog } from '../components/Dialog';

type NoticeScope = 'local' | 'auto' | 'config' | 'latest' | 'versions' | 'rolling';
type Notice = { scope: NoticeScope; text: string; kind: 'success' | 'error' | 'pending' };

type RestoreTarget = { name: string; auto: boolean; label: string };

function backupNotice(status: AutoBackupStatus): Notice {
  const cloud = status.webdav;
  const state = cloud?.state ?? status.lastWebDavSync?.status ?? 'unconfigured';
  const error = cloud ? cloud.error : status.lastWebDavSync?.error;
  switch (state) {
    case 'succeeded': return { scope: 'auto', kind: 'success', text: '本地热备与云端 GFS 滚动同步均已完成' };
    case 'failed': return { scope: 'auto', kind: 'error', text: '本地热备已完成，但云端同步失败：' + (error ?? '请检查配置与网络') };
    case 'partial': return { scope: 'auto', kind: 'error', text: '本地热备已完成，但云端滚动同步部分异常：' + (error ?? '请稍后重试') };
    case 'paused_no_password': return { scope: 'auto', kind: 'error', text: '本地热备已完成；云端因缺少应用密码已暂停同步' };
    case 'unconfigured': return { scope: 'auto', kind: 'success', text: '本地热备已完成（未配置云端 WebDAV）' };
    case 'running': return { scope: 'auto', kind: 'pending', text: '本地热备已完成，云端正在同步' };
  }
}

function rollingLabel(createdAt: string) {
  const time = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).format(new Date(createdAt));
  return '自动滚动快照（' + time + '）';
}

function isOverdue(at: string | null | undefined, hours: number) {
  return !!at && Date.now() - Date.parse(at) > hours * 3600000 * 1.5;
}

function formatBytes(value: number | null) {
  if (value === null) return '大小未知';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function displayNameFromFile(name: string) {
  if (name === 'latest.sagnex.json') return '最新备份';
  return name.replace(/^\d{8}T\d{6}Z-/, '').replace(/\.sagnex\.json$/, '');
}

function BackupTile({ backup, onRestore, onDownload, onDelete }: {
  backup: WebDavBackupEntry;
  onRestore: () => void;
  onDownload: () => void;
  onDelete?: () => void;
}) {
  const displayName = displayNameFromFile(backup.name);
  return <article className={backup.isLatest ? 'backup-tile latest' : 'backup-tile'}>
    <span className={backup.isLatest ? 'backup-kind latest' : 'backup-kind'}><FileClock /></span>
    <div className="backup-meta"><strong title={displayName}>{displayName}</strong><span>{backup.modifiedAt ? formatDate(backup.modifiedAt) : '时间未知'} · {formatBytes(backup.size)}</span></div>
    <div className="backup-item-actions"><button type="button" className="button small" onClick={onRestore}>恢复</button><button type="button" className="icon-button" data-tooltip="下载 JSON" aria-label={`下载${displayName}`} onClick={onDownload}><Download /></button>{onDelete && <button type="button" className="icon-button danger" data-tooltip="删除版本" aria-label={`删除${displayName}`} onClick={onDelete}><Trash2 /></button>}</div>
  </article>;
}

function ModuleNotice({ notice, scope }: { notice: Notice | null; scope: NoticeScope }) {
  if (!notice || notice.scope !== scope) return null;
  return <p role={notice.kind === 'error' ? 'alert' : 'status'} className={`module-notice ${notice.kind}`}>{notice.text}</p>;
}

export function DataPage({ embedded = false }: { embedded?: boolean }) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [importData, setImportData] = useState<unknown>(null);
  const [importName, setImportName] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [endpointInput, setEndpoint] = useState<string>();
  const [usernameInput, setUsername] = useState<string>();
  const [password, setPassword] = useState('');
  const [remotePathInput, setRemotePath] = useState<string>();
  const [backupName, setBackupName] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WebDavBackupEntry | null>(null);

  useEffect(() => {
    if (notice?.kind !== 'success') return;
    const timeout = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const { data: info, isLoading } = useQuery({ queryKey: ['data-info'], queryFn: api.dataInfo });
  const { data: autoBackupStatus } = useQuery({
    queryKey: ['auto-backup-status'],
    queryFn: api.getAutoBackupStatus
  });
  const effectiveAutoBackup = autoBackupStatus ?? info?.autoBackup;
  const { data: webdavConfig } = useQuery({ queryKey: ['webdav-config'], queryFn: api.getWebDavConfig });
  const endpoint = endpointInput ?? webdavConfig?.endpoint ?? 'https://dav.jianguoyun.com/dav/';
  const username = usernameInput ?? webdavConfig?.username ?? '';
  const remotePath = remotePathInput ?? webdavConfig?.remotePath ?? 'Sagnex';
  const connected = Boolean(webdavConfig?.passwordSet);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [expanded,setExpanded] = useState(false);
  const local=effectiveAutoBackup?.local;
  const cloud=effectiveAutoBackup?.webdav;
  const legacy=effectiveAutoBackup?.lastWebDavSync;
  const localAt=local?.lastSuccessAt??effectiveAutoBackup?.lastLocalBackupAt;
  const overdue = isOverdue(localAt, local?.intervalHours ?? 24);
  const localState = overdue || local?.corruptCount ? 'partial' : localAt ? 'succeeded' : 'unconfigured';
  const localLabel = overdue ? '已超期未热备' : local?.corruptCount ? '有异常快照' : localAt ? '正常' : '尚未执行';
  const tiers=(t?:{daily:number;weekly:number;monthly:number})=>t?'日 '+t.daily+' · 周 '+t.weekly+' · 月 '+t.monthly:'—';
  const source=cloud?.credentialSource??webdavConfig?.credentialSource??'none';
  const configured = cloud ? cloud.state !== 'unconfigured' : !!webdavConfig || !!legacy;
  const credentialHint = {
    secret: '已通过 Secret 文件持久化密码',
    env: '已通过环境变量持久化密码',
    memory: '本次运行已在内存中设置密码（重启后需重填）',
    none: configured ? '缺少应用密码，自动同步已暂停' : '需要应用专用密码'
  }[source];
  const securityNote = {
    secret: '应用密码由部署的 Secret 文件提供，重启后自动读取。请在部署端更新密码。',
    env: '应用密码由环境变量提供，重启后自动读取。请在部署端更新密码。',
    memory: '应用密码仅保存在 API 进程内存中。重启后请重新填写，或在部署端配置持久凭据。',
    none: '请填写应用专用密码以启用同步。若需重启后自动同步，请配置 Secret 文件或环境变量。'
  }[source];
  function focusPassword() {
    passwordRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    passwordRef.current?.focus({ preventScroll: true });
  }
  const rolling=useQuery({queryKey:['webdav-auto',webdavConfig?.endpoint,webdavConfig?.username,webdavConfig?.remotePath],queryFn:api.listWebDavAutoBackups,enabled:connected,retry:false});
  const autoDownload=useMutation({mutationFn:api.downloadWebDavAutoBackup,onSuccess:(value,name)=>downloadJson(name,value)});
  const backups = useQuery({
    queryKey: ['webdav-backups',webdavConfig?.endpoint,webdavConfig?.username,webdavConfig?.remotePath],
    queryFn: api.listWebDavBackups,
    enabled: connected,
    retry: false
  });

  const refreshBackups = async () => {
    await queryClient.invalidateQueries({ queryKey: ['webdav-config'] });
    await queryClient.invalidateQueries({queryKey:['auto-backup-status']});
    await queryClient.invalidateQueries({queryKey:['webdav-auto']});
    await queryClient.invalidateQueries({ queryKey: ['webdav-backups'] });
  };
  const exportBackup = useMutation({ mutationFn: api.exportBackup, onSuccess: (value) => downloadJson(`sagnex-backup-${exportStamp()}.json`, value) });
  const runAutoBackup = useMutation({
    mutationFn: api.runAutoBackup,
    onMutate: () => setNotice(null),
    onSuccess: async (status) => {
      queryClient.setQueryData(['auto-backup-status'], status);
      setNotice(backupNotice(status));
      await queryClient.invalidateQueries({queryKey:['webdav-auto']});
      await queryClient.invalidateQueries({queryKey:['webdav-backups']});
      await queryClient.invalidateQueries({ queryKey: ['data-info'] });
    },
    onError: (cause) => {
      setNotice({ scope: 'auto', kind: 'error', text: cause instanceof Error ? cause.message : '执行热备失败' });
    }
  });
  const importBackup = useMutation({
    mutationFn: api.importBackup,
    onSuccess: async (result) => {
      setImportData(null);
      setNotice({ scope: 'local', kind: 'success', text: result.backupPath ? `恢复完成，原数据库已备份至 ${result.backupPath}` : '恢复完成' });
      await queryClient.invalidateQueries();
    }
  });
  const saveConfig = useMutation({
    mutationFn: () => api.saveWebDavConfig({ endpoint, username, password: password || undefined, remotePath }),
    onSuccess: async () => { setPassword(''); setNotice({ scope: 'config', kind: 'success', text: 'WebDAV 配置已保存' }); await refreshBackups(); }
  });
  const testConnection = useMutation({
    mutationFn: async () => {
      await api.saveWebDavConfig({ endpoint, username, password: password || undefined, remotePath });
      setPassword('');
      return api.testWebDav();
    },
    onSuccess: async () => { setPassword(''); setNotice({ scope: 'config', kind: 'success', text: 'WebDAV 连接成功' }); },
    onSettled: refreshBackups
  });
  const latest = useMutation({
    mutationFn: api.pushLatestWebDav,
    onSuccess: async () => { setNotice({ scope: 'latest', kind: 'success', text: '最新备份已更新' }); await refreshBackups(); }
  });
  const named = useMutation({
    mutationFn: (name: string) => api.createNamedWebDav(name),
    onSuccess: async (_result, name) => { setNotice({ scope: 'versions', kind: 'success', text: `版本“${name}”已创建` }); setBackupName(''); await refreshBackups(); }
  });
  const downloadRemote = useMutation({ mutationFn: api.downloadWebDavBackup, onSuccess: (value, name) => downloadJson(name, value) });
  const restoreRemote = useMutation({
    mutationFn: ({ name, auto }: RestoreTarget) => auto ? api.restoreWebDavAutoBackup(name) : api.restoreWebDavBackup(name),
    onSuccess: async (result, { name, auto, label }) => {
      setRestoreTarget(null);
      const scope = auto ? 'rolling' : name === 'latest.sagnex.json' ? 'latest' : 'versions';
      const suffix = result.backupPath ? `，原数据库已备份至 ${result.backupPath}` : '';
      setNotice({ scope, kind: 'success', text: `已从“${label}”恢复${suffix}` });
      await queryClient.invalidateQueries();
    }
  });
  const deleteRemote = useMutation({
    mutationFn: api.deleteWebDavBackup,
    onSuccess: async (_result, name) => { setDeleteTarget(null); setNotice({ scope: 'versions', kind: 'success', text: `版本“${displayNameFromFile(name)}”已删除` }); await refreshBackups(); }
  });

  const sharedBackupError = backups.error || downloadRemote.error;
  const latestBackup = backups.data?.find((backup) => backup.isLatest);
  const versionBackups = backups.data?.filter((backup) => !backup.isLatest) ?? [];

  async function selectFile(file?: File) {
    if (!file) return;
    try {
      setImportData(JSON.parse(await file.text()));
      setImportName(file.name);
      setNotice(null);
    } catch {
      setNotice({ scope: 'local', kind: 'error', text: '无法读取该 JSON 文件' });
    }
    if (fileRef.current) fileRef.current.value = '';
  }

  return <section className={embedded ? 'data-page embedded' : 'page data-page'}>
    {!embedded && <header className="page-head data-page-head"><div><h1>数据与备份</h1><p>管理本地数据文件与云端备份</p></div></header>}
    <div className="data-layout">
      <section className="auto-backup-panel" aria-label="自动定时热备状态">
        <div className="auto-backup-head">
          <div className="local-backup-title">
            <span className="data-panel-icon"><ShieldCheck /></span>
            <div>
              <h2>自动定时热备（GFS 滚动策略）</h2>
              <p>双擎健康总览</p>
            </div>
          </div>
          <button
            className="button primary"
            type="button"
            onClick={() => runAutoBackup.mutate()}
            disabled={runAutoBackup.isPending}
          >
            <Play />{runAutoBackup.isPending ? '热备中...' : '立即执行热备'}
          </button>
        </div>
        <div className="auto-backup-stats">
          <article className="engine-card" data-state={localState}>
            <h3>本地热备 · GFS 滚动</h3>
            <span>{localLabel}</span>
            {localAt && <span>最近成功 {formatDate(localAt)}</span>}
            <div><strong>{local?.uniqueCount??effectiveAutoBackup?.localFileCount??0} 份</strong> <span>{tiers(local?.tiers??effectiveAutoBackup?.retention)}</span></div>
            <small>每 {local?.intervalHours??24}h · 重启自动补跑</small>
            {!!local?.corruptCount&&<p className="engine-warning">{local.corruptCount} 份异常快照已排除</p>}
          </article>
          <article className="engine-card" data-state={cloud?.state??legacy?.status}>
            <h3>云端 WebDAV · GFS 滚动</h3>
            {!configured ? <span>未配置 WebDAV，仅本地备份</span> : <>
            <span>{cloud?({unconfigured:'未配置',paused_no_password:'已暂停',running:'同步中',succeeded:'正常',partial:cloud.error?'部分成功':'等待首次同步',failed:'同步失败'}[cloud.state])+(cloud.lastSuccessAt?' · 最近成功 '+formatDate(cloud.lastSuccessAt):''):legacy?(legacy.status==='succeeded'?'成功 · ':'失败 · ')+formatDate(legacy.at):'未配置'}</span>
            <div><strong>{cloud?.uniqueCount??0} 份</strong> <span>{tiers(cloud?.tiers)}</span></div>
            <small>{{secret:'Secret 已持久化',env:'环境变量已持久化',memory:'仅本次内存有效',none:'未设置凭据'}[source]}</small>
            </>}
            {cloud?.state==='paused_no_password'?<p className="engine-warning" role="alert">缺少应用密码，自动同步已暂停<button type="button" className="button small" onClick={focusPassword}>去补填</button></p>:
            (cloud?.state==='failed'||(cloud?.state==='partial'&&cloud.error))&&<p className="engine-warning" role="alert">{cloud.error}<button type="button" className="button small" disabled={runAutoBackup.isPending} onClick={()=>runAutoBackup.mutate()}>重试同步</button></p>}
          </article>
        </div>
        <ModuleNotice notice={notice} scope="auto" />
      </section>

      <section className="local-backup-bar">
        <div className="local-backup-title"><span className="data-panel-icon"><Database /></span><div><h2>本地数据与文件</h2><p>查看存储位置，导入或导出完整数据</p></div></div>
        <div className="local-backup-summary"><Server /><div><strong>{isLoading ? '读取中...' : `${info?.eventCount ?? 0} 个事件 · ${info?.taskCount ?? 0} 个任务 · ${info?.labelCount ?? 0} 个标签`}</strong><div className="path-list"><p title={info?.databasePath}>数据库：{info?.databasePath}</p><p title={info?.backupDirectory ?? undefined}>恢复前备份：{info?.backupDirectory ?? '内存数据库不创建副本'}</p></div></div></div>
        <div className="local-backup-actions"><button type="button" className="button primary" onClick={() => exportBackup.mutate()} disabled={exportBackup.isPending}><Download />导出 JSON</button><button type="button" className="button" onClick={() => fileRef.current?.click()}><FileUp />导入备份</button><input ref={fileRef} className="sr-only" type="file" accept="application/json,.json" onChange={(event) => void selectFile(event.target.files?.[0])} /></div>
        <ModuleNotice notice={notice} scope="local" />
      </section>

      <section className="webdav-workspace">
        <header className="webdav-heading"><div className="webdav-heading-title"><span className="data-panel-icon cloud"><Cloud /></span><div><h2>WebDAV 云备份</h2><p>连接云端空间，创建和恢复备份版本</p></div></div><button type="button" className="icon-button" data-tooltip="刷新备份" aria-label="刷新备份" onClick={() => void refreshBackups()} disabled={!connected || backups.isFetching}><RefreshCw /></button></header>
        <div className="webdav-config-block">
          <div className="section-label"><h3>连接配置</h3><span>{credentialHint}</span></div>
          <div className="webdav-form">
            <label className="field full"><span>WebDAV 地址</span><input value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="https://dav.example.com/dav/" /></label>
            <label className="field"><span>用户名</span><input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" /></label>
            <label className="field"><span>应用密码</span><input ref={passwordRef} value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete="new-password" placeholder={credentialHint} /></label>
            <label className="field"><span>远端目录</span><input value={remotePath} onChange={(event) => setRemotePath(event.target.value)} placeholder="Sagnex" /></label>
            <div className="webdav-config-actions"><button type="button" className="button" onClick={() => saveConfig.mutate()} disabled={saveConfig.isPending}><Save />保存</button><button type="button" className="button" onClick={() => testConnection.mutate()} disabled={testConnection.isPending}><RefreshCw />测试连接</button></div>
          </div>
          <ModuleNotice notice={notice} scope="config" />
          {(saveConfig.error || testConnection.error) && <p className="module-notice error">{(saveConfig.error || testConnection.error)?.message}</p>}
          <p className="security-note">{securityNote}</p>
        </div>

        {sharedBackupError && <p className="module-notice error backup-shared-error">{sharedBackupError.message}</p>}

        <section className="backup-module latest-backup-module">
          <header className="backup-module-head"><div><h3>最新备份</h3><p>{latestBackup ? '更新后覆盖当前版本' : '尚未创建'}</p></div><button type="button" className="button primary" onClick={() => latest.mutate()} disabled={!connected || latest.isPending}><CloudUpload />{latestBackup ? '立即更新' : '立即创建'}</button></header>
          <ModuleNotice notice={notice} scope="latest" />
          {latest.error && <p className="module-notice error">{latest.error.message}</p>}
          <div className="backup-module-body latest-backup-body">
            {!connected ? <div className="inline-empty">连接 WebDAV 后可创建最新备份</div> : backups.isLoading ? <div className="inline-empty">正在读取最新备份...</div> : latestBackup ? <BackupTile backup={latestBackup} onRestore={() => setRestoreTarget({name:latestBackup.name,auto:false,label:"最新备份"})} onDownload={() => downloadRemote.mutate(latestBackup.name)} /> : <div className="inline-empty">还没有最新备份</div>}
          </div>
        </section>

        <section className="backup-module version-backup-module">
          <header className="backup-module-head version-module-head"><div><h3>手工里程碑</h3><p>永久留存，不参与 GFS 自动清理</p></div><div className="version-create"><input value={backupName} onChange={(event) => setBackupName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && backupName.trim() && connected && !named.isPending) { event.preventDefault(); named.mutate(backupName.trim()); } }} maxLength={80} placeholder="输入版本名称" aria-label="版本名称" disabled={!connected} /><button type="button" className="button" onClick={() => named.mutate(backupName.trim())} disabled={!backupName.trim() || !connected || named.isPending}><FileClock />创建版本</button></div></header>
          <ModuleNotice notice={notice} scope="versions" />
          {named.error && <p className="module-notice error">{named.error.message}</p>}
          <div className="backup-module-body">
            {!connected ? <div className="inline-empty">连接 WebDAV 后可创建版本备份</div> : backups.isLoading ? <div className="inline-empty">正在读取版本备份...</div> : versionBackups.length > 0 ? <div className="backup-grid">{versionBackups.map((backup) => <BackupTile key={backup.name} backup={backup} onRestore={() => setRestoreTarget({name:backup.name,auto:false,label:displayNameFromFile(backup.name)})} onDownload={() => downloadRemote.mutate(backup.name)} onDelete={() => setDeleteTarget(backup)} />)}</div> : <div className="inline-empty">还没有版本备份</div>}
          </div>
        </section>
        <section className="backup-module" aria-label="自动 GFS 滚动快照">
          <header className="backup-module-head"><div><h3>自动 GFS 滚动快照</h3><p>auto/ · 按日、周、月自动保留</p></div>
          {connected&&!rolling.error&&(rolling.data?.length??0)>3&&<button type="button" className="button small" onClick={()=>setExpanded(!expanded)}>{expanded?'收起':'展开全部（'+rolling.data?.length+'）'}</button>}</header>
          <ModuleNotice notice={notice} scope="rolling" />
          <div className="backup-module-body">
          {!connected ? <div className="inline-empty">连接 WebDAV 后可查看快照</div>
            : rolling.isLoading ? <div className="inline-empty">正在读取快照…</div>
            : rolling.error ? <p className="module-notice error">{rolling.error.message}</p>
            : !rolling.data?.length ? <div className="inline-empty">暂无自动快照</div>
            : <div className="backup-grid">{rolling.data.slice(0,expanded?undefined:3).map(entry=>
            <article className="backup-tile" key={entry.name}>
              <span className="backup-kind"><FileClock /></span>
              <div className="backup-meta"><strong>{formatDate(entry.createdAt)} · {formatBytes(entry.size)}</strong>
              <span>{entry.isNewest&&<small className="tier-chip newest">最新</small>}{entry.tiers.map(t=><small className="tier-chip" key={t}>{{daily:'日备',weekly:'周备',monthly:'月备'}[t]}</small>)}</span></div>
              <div className="backup-item-actions"><button type="button" className="button small" onClick={()=>setRestoreTarget({name:entry.name,auto:true,label:rollingLabel(entry.createdAt)})}>恢复</button><button type="button" className="icon-button" data-tooltip="下载 JSON" aria-label="下载自动快照" onClick={()=>autoDownload.mutate(entry.name)}><Download/></button></div>
            </article>)}</div>}
          </div>
          {autoDownload.error&&<p className="module-notice error">{autoDownload.error.message}</p>}
        </section>
      </section>
    </div>
    {importData !== null && <Dialog title="恢复本地备份" onClose={() => setImportData(null)} onSubmit={(event) => { event.preventDefault(); importBackup.mutate(importData); }} submitLabel="备份当前数据并恢复" destructive busy={importBackup.isPending}><p>将使用“{importName}”整体替换当前数据。格式无效或恢复失败时，现有数据不会改变。</p>{importBackup.error && <p className="error-banner">{importBackup.error.message}</p>}</Dialog>}
    {restoreTarget && <Dialog title="恢复云端备份" onClose={() => setRestoreTarget(null)} onSubmit={(event) => { event.preventDefault(); restoreRemote.mutate(restoreTarget); }} submitLabel="备份当前数据并恢复" destructive busy={restoreRemote.isPending}><p>将使用“{restoreTarget.label}”整体替换当前数据，恢复前会自动备份本地数据库。</p>{restoreRemote.error && <p className="error-banner">{restoreRemote.error.message}</p>}</Dialog>}
    {deleteTarget && <Dialog title="删除版本备份" onClose={() => setDeleteTarget(null)} onSubmit={(event) => { event.preventDefault(); deleteRemote.mutate(deleteTarget.name); }} submitLabel="删除备份" destructive busy={deleteRemote.isPending}><p>“{displayNameFromFile(deleteTarget.name)}”将从 WebDAV 永久删除，不影响当前本地数据。</p>{deleteRemote.error && <p className="error-banner">{deleteRemote.error.message}</p>}</Dialog>}
  </section>;
}
