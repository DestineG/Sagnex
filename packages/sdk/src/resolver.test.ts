import { expect, it, vi } from 'vitest';
import { resolveEntity, resolveEvent, resolveTask, ResolutionError } from './resolver.js';
import type { SagnexClient } from './client.js';
const a = { id: 'aaaaaaaa-0000-4000-8000-000000000001', title: 'Alpha' };
const b = { id: 'aaaaaaaa-0000-4000-8000-000000000002', title: 'Alpha beta' };
it('resolves UUID, exactly eight ID characters and unique title substrings', () => { expect(resolveEntity([a, b], a.id)).toBe(a); expect(resolveEntity([a], 'aaaaaaaa')).toBe(a); expect(resolveEntity([a, b], 'BETA')).toBe(b); });
it('never prefers exact title over ambiguous substring and lists full candidates', () => { try { resolveEntity([a, b], 'Alpha'); } catch (error) { expect(error).toBeInstanceOf(ResolutionError); expect((error as ResolutionError).candidates).toEqual([a, b]); expect((error as Error).message).toContain(b.id); } expect(() => resolveEntity([a, b], 'aaaaaaaa')).toThrow('AMBIGUOUS'); });
it('rejects empty, unknown and unsupported short prefixes', () => { for (const q of ['', 'zzzz', 'aaaa']) expect(() => resolveEntity([a], q)).toThrow('NOT_FOUND'); });
it('reads every event page and archived scope before resolving', async () => {
  const listEvents = vi.fn().mockResolvedValueOnce({ events: [a], cursor: 'next' }).mockResolvedValueOnce({ events: [b], cursor: null }).mockResolvedValueOnce({ events: [], cursor: null });
  await expect(resolveEvent({ listEvents } as unknown as SagnexClient, 'Alpha')).rejects.toThrow('AMBIGUOUS');
  expect(listEvents).toHaveBeenCalledTimes(3); expect(listEvents.mock.calls[1]![0].cursor).toBe('next');
});
it('uses complete graphs instead of truncated preview tasks', async () => {
  const task = { ...b, eventId: a.id };
  const client = { listEvents: vi.fn().mockResolvedValue({ events: [a], cursor: null }), getEvent: vi.fn().mockResolvedValue({ ...a, tasks: [task] }) } as unknown as SagnexClient;
  expect((await resolveTask(client, 'beta')).task).toEqual(task);
});
it('uses direct task lookup for stable UUID links and checks explicit event scope', async () => {
  const client = { getTask: vi.fn().mockResolvedValue({ task: { ...b, eventId: a.id }, event: a }), getEvent: vi.fn().mockResolvedValue(b) } as unknown as SagnexClient;
  expect((await resolveTask(client, b.id)).task.id).toBe(b.id);
  await expect(resolveTask(client, b.id, b.id)).rejects.toThrow('NOT_FOUND');
});
