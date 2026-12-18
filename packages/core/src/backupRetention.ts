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

const autoPattern = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})-([a-f0-9]{64})\.sagnex\.json$/;
export function buildWebDavAutoFilename(createdAt:string | Date,id:string,sha256:string) {
  const iso = new Date(createdAt).toISOString();
  const name = iso.replace(/[-:.]/g,'')+'-'+id+'-'+sha256+'.sagnex.json';
  if ((typeof createdAt === 'string' && iso !== createdAt) || !autoPattern.test(name)) throw new Error('Invalid snapshot metadata');
  return name;
}
export function parseWebDavAutoFilename(name:string) {
  const match = autoPattern.exec(name);
  if (!match) return null;
  const [,y,m,d,h,min,s,ms,id,sha256] = match;
  const createdAt = y+'-'+m+'-'+d+'T'+h+':'+min+':'+s+'.'+ms+'Z';
  if (!Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) return null;
  return {createdAt,id:id!,sha256:sha256!};
}
export function summarizeGfsTiers(snapshots:readonly BackupSnapshot[],now:string|Date,policy:GfsPolicy=defaultGfsPolicy) {
  const plan = planGfsRetention(snapshots,now,policy);
  const tierMap = new Map<string,(keyof GfsPolicy)[]>(snapshots.map(s=>[s.id,[]]));
  const tiers = {daily:0,weekly:0,monthly:0};
  for(const tier of ['daily','weekly','monthly'] as const){
    tiers[tier]=plan.tiers[tier].length;
    for(const item of plan.tiers[tier]) tierMap.get(item.id)!.push(tier);
  }
  return {uniqueCount:plan.keep.length,tiers,tierMap};
}
