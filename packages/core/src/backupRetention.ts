export interface BackupSnapshot { id: string; createdAt: string }
export interface GfsPolicy { daily: number; weekly: number; monthly: number }
export const defaultGfsPolicy: Readonly<GfsPolicy> = { daily: 7, weekly: 4, monthly: 12 };
/** UTC calendar buckets, Monday weeks, including the current day/week/month.
 * Newest snapshot wins each bucket; future snapshots are preserved defensively.
 * Tier sets can overlap. Input is never mutated.
 */
export function planGfsRetention<T extends BackupSnapshot>(snapshots: readonly T[], now: string | Date, policy: GfsPolicy = defaultGfsPolicy) {
  const time = new Date(now).getTime();
  if (!Number.isFinite(time) || Object.values(policy).some(n => !Number.isInteger(n) || n < 0)) throw new Error('Invalid retention time or policy');
  if (new Set(snapshots.map(s => s.id)).size !== snapshots.length) throw new Error('Duplicate snapshot id');
  const day = (ms: number) => Math.floor(ms / 86400000);
  const week = (ms: number) => Math.floor((day(ms) + 3) / 7);
  const month = (ms: number) => { const d = new Date(ms); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const tiers = { daily: [] as T[], weekly: [] as T[], monthly: [] as T[] };
  const sorted = [...snapshots].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? -1 : 1));
  const kept = new Set<string>();
  for (const s of sorted) { const t = Date.parse(s.createdAt); if (!Number.isFinite(t)) throw new Error('Invalid snapshot time'); if (t > time) kept.add(s.id); }
  for (const [tier, bucket] of [['daily', day], ['weekly', week], ['monthly', month]] as const) {
    const used = new Set<number>();
    for (const s of sorted) {
      const t = Date.parse(s.createdAt), b = bucket(t), age = bucket(time) - b;
      if (t > time || age < 0 || age >= policy[tier] || used.has(b)) continue;
      used.add(b); tiers[tier].push(s); kept.add(s.id);
    }
  }
  return { keep: sorted.filter(s => kept.has(s.id)), remove: sorted.filter(s => !kept.has(s.id)), tiers };
}
