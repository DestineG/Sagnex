import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EventFormDialog } from './EventFormDialog';

describe('EventFormDialog kind and priority selectors', () => {
  it('defaults kind to project and priority to medium and submits selected values', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(<EventFormDialog labels={[]} onClose={onClose} onCreate={onCreate} />);

    const projectBtn = screen.getByRole('button', { name: '阶段战役' });
    const domainBtn = screen.getByRole('button', { name: '能力领域' });
    expect(projectBtn).toHaveAttribute('aria-pressed', 'true');
    expect(domainBtn).toHaveAttribute('aria-pressed', 'false');

    const highBtn = screen.getByRole('button', { name: '高' });
    const medBtn = screen.getByRole('button', { name: '中' });
    expect(medBtn).toHaveAttribute('aria-pressed', 'true');
    expect(highBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.change(screen.getByPlaceholderText('要完成什么？'), { target: { value: 'CUDA 算子与编译器' } });
    fireEvent.click(domainBtn);
    fireEvent.click(highBtn);
    expect(domainBtn).toHaveAttribute('aria-pressed', 'true');
    expect(highBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '创建并规划' }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        title: 'CUDA 算子与编译器',
        description: '',
        kind: 'domain',
        priority: 'high',
        labelIds: []
      });
    });
  });
});
