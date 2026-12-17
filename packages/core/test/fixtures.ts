import type { Dependency, EventRecord, Task, BackupEnvelopeV4 } from '@sagnex/contracts';
export const id = (n: number) => '00000000-0000-4000-8000-' + n.toString().padStart(12, '0');
export const at = '2026-12-17T00:00:00.000Z';
export const event = (n = 1, patch: Partial<EventRecord> = {}): EventRecord => ({ id: id(n), title: 'Event', description: '', kind: 'project', priority: 'medium', summary: null, archivedAt: null, revision: 1, createdAt: at, updatedAt: at, ...patch });
export const task = (n = 10, patch: Partial<Task> = {}): Task => ({ id: id(n), eventId: id(1), title: 'Task', description: '', status: 'not_started', archivedAt: null, revision: 1, createdAt: at, updatedAt: at, statusChangedAt: at, positionX: 0, positionY: 0, ...patch });
export const dep = (from = 10, to = 11, patch: Partial<Dependency> = {}): Dependency => ({ id: id(100 + from + to), sourceTaskId: id(from), targetTaskId: id(to), createdAt: at, retiredAt: null, retirementReason: null, ...patch });
export const backup = (): BackupEnvelopeV4 => ({ schemaVersion: 4, exportedAt: at, events: [event()], tasks: [task()], taskLayouts: [{ taskId: id(10), x: 0, y: 0 }], labels: [], eventLabels: [], dependencies: [], taskStateChanges: [], comments: [], focusItems: [], eventRelations: [], taskMoves: [], operationReceipts: [] });
