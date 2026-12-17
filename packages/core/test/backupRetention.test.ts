import { expect, it } from 'vitest';
import { planGfsRetention } from '../src/index.js';
it('keeps newest per UTC bucket, unions tiers and prunes old snapshots', () => {
  const snapshots = [{ id: 'old', createdAt: '2020-01-01' }, { id: 'month', createdAt: '2026-01-31' }, { id: 'day1', createdAt: '2026-12-17T01:00:00Z' }, { id: 'day2', createdAt: '2026-12-17T02:00:00Z' }, { id: 'week', createdAt: '2026-11-23' }];
  const result = planGfsRetention(snapshots, '2026-12-17T03:00:00Z');
  expect(result.keep.map(s => s.id)).toEqual(['day2', 'week', 'month']);
  expect(result.remove.map(s => s.id)).toEqual(['day1', 'old']);
  expect(snapshots[0]!.id).toBe('old');
});
it('handles Monday/year boundaries, leap dates, empty and zero policies', () => {
  const snapshots = [{ id: 'sunday', createdAt: '2025-12-28' }, { id: 'monday', createdAt: '2025-12-29' }];
  expect(planGfsRetention(snapshots, '2026-01-01', { daily: 0, weekly: 1, monthly: 0 }).keep.map(s => s.id)).toEqual(['monday']);
  expect(planGfsRetention([], '2024-02-29').keep).toEqual([]);
  expect(planGfsRetention(snapshots, '2026-01-01', { daily: 0, weekly: 0, monthly: 0 }).remove).toHaveLength(2);
});
it('rejects invalid times/policies/duplicates and protects future files', () => {
  expect(() => planGfsRetention([], 'bad')).toThrow();
  expect(() => planGfsRetention([], '2026-01-01', { daily: -1, weekly: 0, monthly: 0 })).toThrow();
  expect(() => planGfsRetention([{ id: 'x', createdAt: 'bad' }], '2026-01-01')).toThrow();
  expect(() => planGfsRetention([{ id: 'x', createdAt: '2026-01-01' }, { id: 'x', createdAt: '2026-01-01' }], '2026-01-01')).toThrow();
  expect(planGfsRetention([{ id: 'future', createdAt: '2027-01-01' }], '2026-01-01').keep).toHaveLength(1);
});
it('default month retention spans exactly twelve calendar buckets', () => {
  const snapshots = [{ id: 'last-year', createdAt: '2025-12-31' }, { id: 'january', createdAt: '2026-01-01' }, { id: 'now', createdAt: '2026-12-17' }];
  expect(planGfsRetention(snapshots, '2026-12-17').keep.map(s => s.id)).toEqual(['now', 'january']);
});
