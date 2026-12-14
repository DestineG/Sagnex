import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EventFormDialog } from './EventFormDialog';

describe('EventFormDialog priority selector', () => {
  it('defaults priority to medium and submits selected priority', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(<EventFormDialog labels={[]} onClose={onClose} onCreate={onCreate} />);

    // Default selected is 中
    const highBtn = screen.getByRole('button', { name: '高' });
    const medBtn = screen.getByRole('button', { name: '中' });
    expect(medBtn).toHaveAttribute('aria-pressed', 'true');
    expect(highBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.change(screen.getByPlaceholderText('要完成什么？'), { target: { value: '重要里程碑' } });
    fireEvent.click(highBtn);
    expect(highBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '创建并规划' }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        title: '重要里程碑',
        description: '',
        priority: 'high',
        labelIds: []
      });
    });
  });
});
