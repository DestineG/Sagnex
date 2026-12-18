import type { AutoBackupStatus } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { Shell } from '../components/Shell';
import { SettingsPage } from './SettingsPage';

function renderSettings(initialEntry = '/settings') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

type Cloud = NonNullable<AutoBackupStatus['webdav']>;
function statusFor(state: Cloud['state']): AutoBackupStatus {
  const tiers = { daily: 1, weekly: 1, monthly: 1 };
  const at = '2001-01-01T00:00:00.000Z';
  return {
    lastLocalBackupAt: at,
    localFileCount: 1,
    retention: tiers,
    lastWebDavSync: null,
    local: { lastAttemptAt: at, lastSuccessAt: at, uniqueCount: 1, tiers, intervalHours: 24, corruptCount: 0 },
    webdav: {
      state,
      credentialSource: state === 'paused_no_password' || state === 'unconfigured' ? 'none' : 'env',
      lastAttemptAt: null,
      lastSuccessAt: null,
      uniqueCount: 0,
      tiers,
      latestStatus: null,
      pruneStatus: null,
      error: state === 'failed' ? '网络不可用' : null,
      instanceId: 'test'
    }
  };
}

function mockSettings(state: Cloud['state']) {
  const status = statusFor(state);
  vi.spyOn(api, 'dataInfo').mockResolvedValue({
    databasePath: 'db',
    backupDirectory: null,
    eventCount: 0,
    taskCount: 0,
    labelCount: 0
  });
  vi.spyOn(api, 'getAutoBackupStatus').mockResolvedValue(status);
  vi.spyOn(api, 'getWebDavConfig').mockResolvedValue(
    state === 'unconfigured'
      ? null
      : {
          endpoint: 'https://example.invalid',
          username: 'user',
          remotePath: 'test',
          passwordSet: state !== 'paused_no_password',
          credentialSource: status.webdav!.credentialSource
        }
  );
  vi.spyOn(api, 'listWebDavBackups').mockResolvedValue([]);
  vi.spyOn(api, 'listWebDavAutoBackups').mockResolvedValue([]);
}

describe('SettingsPage tabs and Auto-Backup panel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['paused_no_password', 'failed', 'succeeded', 'unconfigured'] as const)(
    'renders the accessible sidebar reminder for %s',
    (state) => {
      const client = new QueryClient();
      client.setQueryData(['auto-backup-status'], statusFor(state));
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <Shell />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const dot = screen.queryByRole('status');
      if (state === 'failed' || state === 'paused_no_password') {
        expect(dot).toHaveAccessibleName(state === 'failed' ? '云端备份失败' : '云端备份暂停，请补填密码');
      } else expect(dot).toBeNull();
    }
  );

  it.each([
    ['failed', '本地热备已完成，但云端同步失败：网络不可用', 'error'],
    ['partial', '本地热备已完成，但云端滚动同步部分异常：请稍后重试', 'error'],
    ['paused_no_password', '本地热备已完成；云端因缺少应用密码已暂停同步', 'error'],
    ['succeeded', '本地热备与云端 GFS 滚动同步均已完成', 'success'],
    ['unconfigured', '本地热备已完成（未配置云端 WebDAV）', 'success']
  ] as const)('reports actual backup result for %s', async (state, text, kind) => {
    mockSettings(state);
    vi.spyOn(api, 'runAutoBackup').mockResolvedValue(statusFor(state));
    renderSettings();
    expect((await screen.findByText('已超期未热备')).closest('article')).toHaveAttribute('data-state', 'partial');
    if (state === 'unconfigured') {
      const card = screen.getByText('云端 WebDAV · GFS 滚动').closest('article')!;
      expect(card).toHaveTextContent('未配置 WebDAV，仅本地备份');
      expect(card).not.toHaveTextContent('0 份');
    }
    fireEvent.click(screen.getByRole('button', { name: state === 'failed' ? '重试同步' : '立即执行热备' }));
    expect(await screen.findByText(text)).toHaveClass('module-notice', kind);
    if (kind === 'error') expect(document.querySelector('.module-notice.success')).toBeNull();
  });

  it.each([true, false])('keeps empty and error messages outside the snapshot grid (error %s)', async (failed) => {
    mockSettings('succeeded');
    if (failed) vi.mocked(api.listWebDavAutoBackups).mockRejectedValue(new Error('读取目录失败'));
    renderSettings();
    const area = screen.getByRole('region', { name: '自动 GFS 滚动快照' });
    const message = await within(area).findByText(failed ? '读取目录失败' : '暂无自动快照');
    expect(message).toHaveClass(failed ? 'module-notice error' : 'inline-empty');
    expect(area.querySelector('.backup-grid')).toBeNull();
  });

  it('expands the newest three and restores a dated snapshot inside the rolling module', async () => {
    mockSettings('succeeded');
    vi.mocked(api.listWebDavAutoBackups).mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        name: 'opaque-name-' + i,
        id: crypto.randomUUID(),
        sha256: 'a'.repeat(64),
        size: 10,
        etag: null,
        createdAt: new Date(Date.UTC(2026, 11, 17 - i)).toISOString(),
        tiers: ['daily'],
        isNewest: i === 0
      }))
    );
    const restore = vi.spyOn(api, 'restoreWebDavAutoBackup').mockResolvedValue({ backupPath: null });
    renderSettings();
    const area = within(screen.getByRole('region', { name: '自动 GFS 滚动快照' }));
    expect(await area.findAllByText('恢复')).toHaveLength(3);
    expect(screen.getByLabelText('应用密码')).toHaveAttribute('placeholder', '已通过环境变量持久化密码');
    fireEvent.click(area.getByText(/展开全部/));
    expect(area.getAllByText('恢复')).toHaveLength(5);
    fireEvent.click(area.getAllByText('恢复')[4]!);
    fireEvent.click(screen.getByRole('button', { name: '备份当前数据并恢复' }));
    expect(await area.findByText(/已从“自动滚动快照（2026-12-\d\d \d\d:\d\d）”恢复/)).toHaveClass('success');
    expect(restore).toHaveBeenCalledWith('opaque-name-4');
  });

  it.each([true, false])('shows health, password focus and read-only snapshots (paused %s)', async (paused) => {
    const tiers = { daily: 1, weekly: 1, monthly: 1 };
    const createdAt = '2026-12-17T03:00:00.000Z';
    const credentialSource = paused ? 'none' : 'memory';
    vi.spyOn(api, 'getWebDavConfig').mockResolvedValue({
      endpoint: 'https://example.invalid',
      username: 'u',
      remotePath: 'test',
      passwordSet: !paused,
      credentialSource
    });
    vi.spyOn(api, 'listWebDavBackups').mockResolvedValue([]);
    vi.spyOn(api, 'listWebDavAutoBackups').mockResolvedValue([
      {
        name: 'sample',
        id: crypto.randomUUID(),
        sha256: 'a'.repeat(64),
        size: 10,
        etag: null,
        createdAt,
        tiers: ['daily'],
        isNewest: true
      }
    ]);
    vi.spyOn(api, 'dataInfo').mockResolvedValue({
      databasePath: 'db',
      backupDirectory: null,
      eventCount: 0,
      taskCount: 0,
      labelCount: 0
    });
    vi.spyOn(api, 'getAutoBackupStatus').mockResolvedValue({
      lastLocalBackupAt: null,
      localFileCount: 0,
      retention: tiers,
      lastWebDavSync: null,
      webdav: {
        state: paused ? 'paused_no_password' : 'succeeded',
        credentialSource,
        lastAttemptAt: createdAt,
        lastSuccessAt: createdAt,
        uniqueCount: 1,
        tiers,
        latestStatus: null,
        pruneStatus: null,
        error: null,
        instanceId: 'demo'
      }
    });
    renderSettings();
    expect(screen.getByText('本地热备 · GFS 滚动')).toBeInTheDocument();
    expect(screen.getByText('云端 WebDAV · GFS 滚动')).toBeInTheDocument();
    if (paused) {
      const scroll = vi.fn();
      screen.getByLabelText('应用密码').scrollIntoView = scroll;
      fireEvent.click(await screen.findByText('去补填'));
      expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
      expect(screen.getByLabelText('应用密码')).toHaveFocus();
    } else {
      const area = within(screen.getByRole('region', { name: '自动 GFS 滚动快照' }));
      expect(await area.findByText('日备')).toBeInTheDocument();
      expect(area.queryByRole('button', { name: /删除/ })).toBeNull();
      expect(area.getByText('恢复')).toBeInTheDocument();
    }
  });

  it('displays GFS auto-backup status, triggers immediate hot backup, and switches to Labels tab', async () => {
    const initialStatus: AutoBackupStatus = {
      lastLocalBackupAt: '2026-12-17T03:00:00.000Z',
      localFileCount: 11,
      retention: { daily: 7, weekly: 4, monthly: 12 },
      lastWebDavSync: { at: '2026-12-17T03:00:05.000Z', status: 'succeeded', error: null }
    };
    const updatedStatus: AutoBackupStatus = {
      ...initialStatus,
      lastLocalBackupAt: '2026-12-17T10:30:00.000Z',
      localFileCount: 12
    };

    vi.spyOn(api, 'dataInfo').mockResolvedValue({
      databasePath: '/data/sagnex.sqlite',
      backupDirectory: '/data/backups',
      eventCount: 23,
      taskCount: 111,
      labelCount: 8,
      autoBackup: initialStatus
    });
    vi.spyOn(api, 'getAutoBackupStatus').mockResolvedValue(initialStatus);
    vi.spyOn(api, 'getWebDavConfig').mockResolvedValue(null);
    vi.spyOn(api, 'listLabels').mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'HPC',
        color: '#176b4b',
        icon: 'code-2',
        usageCount: 3,
        createdAt: '2026-12-01T00:00:00.000Z'
      }
    ]);
    const runSpy = vi.spyOn(api, 'runAutoBackup').mockResolvedValue(updatedStatus);

    renderSettings();
    await waitFor(() => expect(screen.getByText('11 份')).toBeInTheDocument());
    expect(screen.getByText('自动定时热备（GFS 滚动策略）')).toBeInTheDocument();
    expect(screen.getByText('日 7 · 周 4 · 月 12')).toBeInTheDocument();
    expect(screen.getByText(/成功 ·/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '立即执行热备' }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByText('12 份')).toBeInTheDocument());

    // Switch to Labels tab
    fireEvent.click(screen.getByRole('tab', { name: '领域标签' }));
    await waitFor(() => expect(screen.getByText('HPC')).toBeInTheDocument());
  });
});
