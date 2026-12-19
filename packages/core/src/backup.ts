import { backupEnvelopeV3Schema, backupEnvelopeV4Schema, type BackupEnvelopeV3, type BackupEnvelopeV4 } from '@sagnex/contracts';
import { detectCycle } from './dag.js';
export function adaptBackupV3ToV4(input: BackupEnvelopeV3 | unknown): BackupEnvelopeV4 {
  const v3 = backupEnvelopeV3Schema.parse(input);
  return {
    schemaVersion: 4, exportedAt: v3.exportedAt, labels: v3.labels, eventLabels: v3.eventLabels,
    events: v3.events.map(e => ({ ...e, kind: 'project', summary: null, revision: 1 })),
    tasks: v3.tasks.map(t => ({ id: t.id, eventId: t.eventId, title: t.title, description: t.description, dueDate: null, nodeKind: 'task' as const, status: t.status, createdAt: t.createdAt, updatedAt: t.updatedAt, statusChangedAt: t.statusChangedAt, archivedAt: null, revision: 1 })),
    taskLayouts: v3.tasks.map(t => ({ taskId: t.id, x: t.positionX, y: t.positionY })),
    dependencies: v3.dependencies.map(d => ({ id: d.id, sourceTaskId: d.sourceTaskId, targetTaskId: d.targetTaskId, createdAt: d.createdAt, retiredAt: null, retirementReason: null })),
    taskStateChanges: v3.stateChanges.map(s => ({ ...s, eventIdAtRecord: null })),
    comments: v3.taskComments.map(c => ({ ...c, eventId: null, kind: 'note', eventIdAtRecord: null })),
    focusItems: [], eventRelations: [], taskMoves: [], operationReceipts: []
  };
}
export interface IntegrityIssue { path: string; message: string }
/** Returns every detected error, never silently drops an invalid record. */
export function validateBackupV4Integrity(input: unknown): { valid: boolean; issues: IntegrityIssue[] } {
  const parsed = backupEnvelopeV4Schema.safeParse(input);
  if (!parsed.success) return { valid: false, issues: parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) };
  const b = parsed.data, issues: IntegrityIssue[] = [];
  const fail = (path: string, message: string) => { issues.push({ path, message }); };
  const unique = (path: string, keys: string[]) => { const seen = new Set<string>(); keys.forEach((k, i) => { if (seen.has(k)) fail(path + '.' + i, 'Duplicate identity'); seen.add(k); }); };
  for (const key of ['events', 'labels', 'tasks', 'dependencies', 'taskStateChanges', 'comments', 'focusItems', 'eventRelations', 'taskMoves'] as const) unique(key, b[key].map(v => v.id));
  unique('taskLayouts', b.taskLayouts.map(v => v.taskId)); unique('eventLabels', b.eventLabels.map(v => v.eventId + '/' + v.labelId)); unique('operationReceipts', b.operationReceipts.map(v => v.operationKey));
  unique('labels', b.labels.map(v => v.name.trim().toLocaleLowerCase()));
  const layouts = new Set(b.taskLayouts.map(v => v.taskId));
  b.tasks.forEach((v, i) => { if (!layouts.has(v.id)) fail('tasks.' + i, 'Missing task layout: ' + v.id); });
  const events = new Map(b.events.map(v => [v.id, v])), tasks = new Map(b.tasks.map(v => [v.id, v])), labels = new Set(b.labels.map(v => v.id));
  const fk = (path: string, id: string | null, set: { has(id: string): boolean }) => { if (id !== null && !set.has(id)) fail(path, 'Missing reference: ' + id); };
  b.tasks.forEach((v, i) => fk('tasks.' + i, v.eventId, events));
  b.taskLayouts.forEach((v, i) => fk('taskLayouts.' + i, v.taskId, tasks));
  b.eventLabels.forEach((v, i) => { fk('eventLabels.' + i, v.eventId, events); fk('eventLabels.' + i, v.labelId, labels); });
  const activeEdges = new Set<string>();
  b.dependencies.forEach((v, i) => {
    fk('dependencies.' + i, v.sourceTaskId, tasks); fk('dependencies.' + i, v.targetTaskId, tasks);
    const s = tasks.get(v.sourceTaskId), t = tasks.get(v.targetTaskId);
    if (v.retiredAt === null && s && t && (s.eventId !== t.eventId || s.archivedAt !== null || t.archivedAt !== null)) fail('dependencies.' + i, 'Active endpoints must be unarchived and in the same event');
    if (v.retiredAt === null) {
      const key = v.sourceTaskId + '/' + v.targetTaskId;
      if (activeEdges.has(key)) fail('dependencies.' + i, 'Duplicate identity');
      activeEdges.add(key);
    }
  });
  if (detectCycle([...tasks.keys()], b.dependencies)) fail('dependencies', 'Active dependency cycle');
  b.taskStateChanges.forEach((v, i) => { fk('taskStateChanges.' + i, v.taskId, tasks); fk('taskStateChanges.' + i, v.eventIdAtRecord, events); });
  b.comments.forEach((v, i) => { fk('comments.' + i, v.taskId, tasks); fk('comments.' + i, v.eventId, events); fk('comments.' + i, v.eventIdAtRecord, events); });
  b.focusItems.forEach((v, i) => { fk('focusItems.' + i, v.taskId, tasks); fk('focusItems.' + i, v.eventId, events); const t = v.taskId ? tasks.get(v.taskId) : undefined; const e = events.get(v.eventId ?? t?.eventId ?? ''); if (t?.archivedAt || e?.archivedAt) fail('focusItems.' + i, 'Archived focus target'); });
  unique('focusItems', b.focusItems.map(v => v.eventId ? 'event/' + v.eventId : 'task/' + v.taskId));
  b.eventRelations.forEach((v, i) => { fk('eventRelations.' + i, v.sourceEventId, events); fk('eventRelations.' + i, v.targetEventId, events); fk('eventRelations.' + i, v.targetTaskId, tasks); });
  unique('eventRelations', b.eventRelations.map(v => v.sourceEventId + '/' + v.kind + '/' + (v.targetEventId !== null ? 'event:' + v.targetEventId : 'task:' + v.targetTaskId)));
  b.taskMoves.forEach((v, i) => { fk('taskMoves.' + i, v.taskId, tasks); fk('taskMoves.' + i, v.fromEventId, events); fk('taskMoves.' + i, v.toEventId, events); });
  return { valid: issues.length === 0, issues };
}
