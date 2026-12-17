import type { Dependency, EventRecord, MoveTasksPreviewInput, MoveTasksPreviewResult, Task, TaskLayout } from '@sagnex/contracts';
import { moveTasksPreviewInputSchema } from '@sagnex/contracts';
import { DomainError } from './taskTransition.js';
export interface CanvasNode extends TaskLayout { width: number; height: number }
export interface TaskMoveContext { source: EventRecord; target: EventRecord; tasks: readonly Task[]; dependencies: readonly Dependency[]; canvas: readonly CanvasNode[]; gap?: number }
// Portable SHA-256: no Node crypto, IO, clocks, random IDs, or asynchronous runtime.
function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text), length = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(length); data.set(bytes); data[bytes.length] = 128;
  const view = new DataView(data.buffer); view.setUint32(length - 8, Math.floor(bytes.length / 0x20000000)); view.setUint32(length - 4, bytes.length * 8);
  const primes: number[] = [];
  for (let n = 2; primes.length < 64; n++) if (!primes.some(p => p * p <= n && n % p === 0)) primes.push(n);
  const h = primes.slice(0, 8).map(p => (Math.sqrt(p) % 1 * 0x100000000) | 0), k = primes.map(p => (Math.cbrt(p) % 1 * 0x100000000) | 0);
  const r = (x: number, n: number) => x >>> n | x << (32 - n);
  for (let offset = 0; offset < length; offset += 64) {
    const w = new Int32Array(64);
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(offset + i * 4);
    for (let i = 16; i < 64; i++) { const a = w[i - 15]!, b = w[i - 2]!; w[i] = w[i - 16]! + (r(a, 7) ^ r(a, 18) ^ a >>> 3) + w[i - 7]! + (r(b, 17) ^ r(b, 19) ^ b >>> 10); }
    let [a, b, c, d, e, f, g, hh] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const t1 = hh + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + (e & f ^ ~e & g) + k[i]! + w[i]!;
      const t2 = (r(a, 2) ^ r(a, 13) ^ r(a, 22)) + (a & b ^ a & c ^ b & c);
      hh = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => { h[i] = h[i]! + v | 0; });
  }
  return h.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function planTaskMove(input: MoveTasksPreviewInput, context: TaskMoveContext): MoveTasksPreviewResult {
  moveTasksPreviewInputSchema.parse(input);
  const { source, target } = context;
  if (source.id !== input.sourceEventId || target.id !== input.targetEventId) throw new DomainError('VALIDATION_ERROR', 'Event context mismatch');
  if (source.archivedAt || target.archivedAt) throw new DomainError('ARCHIVED_ENTITY', 'Cannot move from or to archived event');
  const ids = new Set(input.taskIds), all = new Map(context.tasks.map(t => [t.id, t]));
  const tasks = [...ids].sort().map(id => { const t = all.get(id); if (!t || t.eventId !== source.id) throw new DomainError('VALIDATION_ERROR', 'Task not in source'); if (t.archivedAt) throw new DomainError('ARCHIVED_ENTITY', 'Archived task'); return t; });
  const edges = context.dependencies.filter(d => d.retiredAt == null).sort((a, b) => a.id < b.id ? -1 : 1);
  const retainedDependencies = edges.filter(d => ids.has(d.sourceTaskId) && ids.has(d.targetTaskId));
  const boundaryDependencies = edges.filter(d => ids.has(d.sourceTaskId) !== ids.has(d.targetTaskId)).map(dependency => {
    const sourceTask = all.get(dependency.sourceTaskId), targetTask = all.get(dependency.targetTaskId);
    if (!sourceTask || !targetTask) throw new DomainError('VALIDATION_ERROR', 'Missing boundary task');
    return { dependency, sourceTask, targetTask };
  });
  const canvas = new Map(context.canvas.map(n => [n.taskId, n]));
  const relevant = context.tasks.filter(t => ids.has(t.id) || t.eventId === target.id && !t.archivedAt);
  for (const t of relevant) { const n = canvas.get(t.id); if (!n || ![n.x, n.y, n.width, n.height].every(Number.isFinite) || n.width <= 0 || n.height <= 0) throw new DomainError('VALIDATION_ERROR', 'Measured canvas bounds required'); }
  const moving = tasks.map(t => canvas.get(t.id)!);
  const destination = relevant.filter(t => t.eventId === target.id).map(t => canvas.get(t.id)!);
  const gap = context.gap ?? 80;
  if (!Number.isFinite(gap) || gap < 0) throw new DomainError('VALIDATION_ERROR', 'Invalid canvas gap');
  const offset = destination.length ? { x: Math.max(...destination.map(n => n.x + n.width)) + gap - Math.min(...moving.map(n => n.x)), y: Math.min(...destination.map(n => n.y)) - Math.min(...moving.map(n => n.y)) } : { x: 0, y: 0 };
  const layouts = moving.map(n => ({ taskId: n.taskId, x: n.x + offset.x, y: n.y + offset.y }));
  const plan = { sourceEventId: source.id, targetEventId: target.id, tasks, retainedDependencies, boundaryDependencies, sourceRevision: source.revision, targetRevision: target.revision, offset, layouts };
  return { ...plan, planHash: sha256(canonical({ plan, canvas: relevant.map(t => canvas.get(t.id)!).sort((a, b) => a.taskId < b.taskId ? -1 : 1) })) };
}
