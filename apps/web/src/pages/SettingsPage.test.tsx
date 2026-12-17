import type { AutoBackupStatus } from '@sagnex/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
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

describe('SettingsPage tabs and Auto-Backup panel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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
      { id: '11111111-1111-4111-8111-111111111111', name: 'HPC', color: '#176b4b', icon: 'code-2', usageCount: 3, createdAt: '2026-12-01T00:00:00.000Z' }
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
