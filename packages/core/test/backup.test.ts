import { expect, it } from 'vitest';
import { adaptBackupV3ToV4, validateBackupV4Integrity } from '../src/index.js';
import { backupEnvelopeV4Schema } from '@sagnex/contracts';
import { backup, event, task, dep, id, at } from './fixtures.js';
it('adapts v3 defaults without altering identities, text, coordinates or time', () => {
  const b = adaptBackupV3ToV4({ schemaVersion: 3, exportedAt: at, labels: [], events: [{ id: id(1), title: '  history  ', description: 'x'.repeat(3000), archivedAt: null, createdAt: at, updatedAt: at }], eventLabels: [], tasks: [{ ...task(), statusChangedAt: undefined }], dependencies: [], stateChanges: [{ id: id(40), taskId: id(10), fromStatus: 'not_started', toStatus: 'completed', comment: null, changedAt: at }], taskComments: [{ id: id(50), taskId: id(10), content: '  unchanged  ', createdAt: at }] });
  expect(b.events[0]).toMatchObject({ kind: 'project', priority: 'medium', revision: 1, summary: null, title: '  history  ' });
  expect(b.taskLayouts[0]).toEqual({ taskId: id(10), x: 0, y: 0 });
  expect(b.tasks[0]!.statusChangedAt).toBe(at);
  expect(b.comments[0]).toMatchObject({ content: '  unchanged  ', eventId: null, eventIdAtRecord: null, kind: 'note' });
  expect(b.taskStateChanges[0]!.eventIdAtRecord).toBeNull();
  expect(validateBackupV4Integrity(b).valid).toBe(true);
});
it('round-trips v4 long history unchanged', () => {
  const b = backup(); b.comments.push({ id: id(50), eventId: id(1), taskId: null, eventIdAtRecord: null, kind: 'decision', content: '  ' + 'x'.repeat(50000), createdAt: at });
  expect(backupEnvelopeV4Schema.parse(JSON.parse(JSON.stringify(b))).comments).toEqual(b.comments);
});
it('collects missing FK and duplicate errors', () => {
  const b = backup(); b.tasks.push(task()); b.eventLabels.push({ eventId: id(999), labelId: id(998) }); b.taskLayouts.push({ taskId: id(997), x: 0, y: 0 });
  expect(validateBackupV4Integrity(b).issues.length).toBeGreaterThanOrEqual(4);
});
it('rejects active cross-event, archived, duplicate and cyclic dependencies; allows retired cross-event history', () => {
  const b = backup(); b.events.push(event(2)); b.tasks.push(task(11, { eventId: id(2) })); b.taskLayouts.push({ taskId: id(11), x: 0, y: 0 }); b.dependencies.push(dep());
  expect(validateBackupV4Integrity(b).valid).toBe(false);
  b.dependencies[0]!.retiredAt = at; expect(validateBackupV4Integrity(b).valid).toBe(true);
  b.dependencies[0]!.retiredAt = null; b.tasks[1]!.eventId = id(1); b.tasks[1]!.archivedAt = at;
  expect(validateBackupV4Integrity(b).valid).toBe(false);
  b.tasks[1]!.archivedAt = null; b.dependencies.push(dep(11, 10));
  expect(validateBackupV4Integrity(b).issues.some(i => i.message.includes('cycle'))).toBe(true);
  b.dependencies = [dep(), dep(10, 11, { id: id(200) })];
  expect(validateBackupV4Integrity(b).valid).toBe(false);
});
it('validates historical FKs, focus archive/uniqueness, relation targets and receipt JSON', () => {
  const b = backup();
  b.focusItems.push({ id: id(30), taskId: id(10), eventId: null, createdAt: at }, { id: id(31), taskId: id(10), eventId: null, createdAt: at });
  b.taskMoves.push({ id: id(40), taskId: id(10), fromEventId: id(999), toEventId: id(1), movedAt: at, operationKey: null });
  b.eventRelations.push({ id: id(50), sourceEventId: id(1), targetEventId: id(999), targetTaskId: null, kind: 'follows', createdAt: at });
  expect(validateBackupV4Integrity(b).issues).toHaveLength(3);
  b.operationReceipts.push({ operationKey: 'x', requestHash: 'abc', responseJson: 'bad JSON', createdAt: at });
  expect(validateBackupV4Integrity(b).valid).toBe(false);
});
