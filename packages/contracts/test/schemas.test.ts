import { describe, expect, it } from 'vitest';
import { backupEnvelopeV3Schema, backupEnvelopeV4Schema, commentSchema, focusItemSchema, eventRelationSchema, eventShareBundleSchema, createCommentInputSchema, removeFocusInputSchema, planEventInputSchema, updateEventInputSchema, transitionTaskInputSchema, moveTasksApplyInputSchema } from '../src/index.js';
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString().padStart(12, '0');
const at = '2026-12-17T00:00:00Z';
describe('XOR', () => {
  for (const [name, schema, base] of [
    ['comment', commentSchema, { id: id(3), content: '', kind: 'note', createdAt: at, eventIdAtRecord: null }],
    ['focus', focusItemSchema, { id: id(3), createdAt: at }]
  ] as const) it(name, () => {
    expect(schema.safeParse({ ...base, eventId: id(1), taskId: null }).success).toBe(true);
    expect(schema.safeParse({ ...base, eventId: null, taskId: id(2) }).success).toBe(true);
    expect(schema.safeParse({ ...base, eventId: id(1), taskId: id(2) }).success).toBe(false);
    expect(schema.safeParse({ ...base, eventId: null, taskId: null }).success).toBe(false);
  });
  it('relation has exclusive target, forbids self links and task follows', () => {
    const base = { id: id(3), sourceEventId: id(1), createdAt: at, kind: 'follows', targetEventId: id(2), targetTaskId: null };
    expect(eventRelationSchema.safeParse(base).success).toBe(true);
    expect(eventRelationSchema.safeParse({ ...base, targetTaskId: id(2) }).success).toBe(false);
    expect(eventRelationSchema.safeParse({ ...base, targetEventId: id(1) }).success).toBe(false);
    expect(eventRelationSchema.safeParse({ ...base, targetEventId: null, targetTaskId: id(2) }).success).toBe(false);
    expect(eventRelationSchema.safeParse({ ...base, kind: 'contributes_to', targetEventId: null, targetTaskId: id(2) }).success).toBe(true);
  });
});
it('new comments trim and bound input, never accept ambiguous targets', () => {
  expect(createCommentInputSchema.parse({ eventId: id(1), content: ' hi ' })).toEqual({ eventId: id(1), content: 'hi', kind: 'note' });
  expect(createCommentInputSchema.safeParse({ eventId: id(1), taskId: id(2), content: 'hi' }).success).toBe(false);
  expect(createCommentInputSchema.safeParse({ eventId: id(1), content: 'x'.repeat(1001) }).success).toBe(false);
});
it('updates never inject create defaults, revisions stay positive', () => {
  expect(updateEventInputSchema.parse({ summary: null })).toEqual({ summary: null });
  expect(updateEventInputSchema.safeParse({ expectedRevision: 0 }).success).toBe(false);
  expect(transitionTaskInputSchema.parse({ toStatus: 'completed' })).toMatchObject({ confirmSoftDependencies: false });
});
it('focus removal requires explicit target or event scope all', () => {
  expect(removeFocusInputSchema.safeParse({ eventId: id(1) }).success).toBe(false);
  expect(removeFocusInputSchema.safeParse({ eventId: id(1), scope: 'all' }).success).toBe(true);
  expect(removeFocusInputSchema.safeParse({ target: { type: 'event', eventId: id(1), taskId: id(2) } }).success).toBe(false);
});
it('plan task keys and focus keys must resolve and be unique', () => {
  const base = { title: 'plan', tasks: [{ key: 'a', title: 'A' }], edges: [] };
  expect(planEventInputSchema.safeParse(base).success).toBe(true);
  expect(planEventInputSchema.safeParse({ ...base, tasks: [...base.tasks, ...base.tasks] }).success).toBe(false);
  expect(planEventInputSchema.safeParse({ ...base, edges: [{ sourceKey: 'a', targetKey: 'b' }] }).success).toBe(false);
  expect(planEventInputSchema.safeParse({ ...base, focus: { type: 'tasks', taskKeys: ['b'] } }).success).toBe(false);
});
it('move retirement requires explanation', () => {
  expect(moveTasksApplyInputSchema.safeParse({ sourceEventId: id(1), targetEventId: id(2), taskIds: [id(3)], planHash: 'hash', expectedSourceRevision: 1, expectedTargetRevision: 1, retireDependencyIds: [id(4)] }).success).toBe(false);
});
const v3 = { schemaVersion: 3, exportedAt: at, events: [{ id: id(1), title: ' E ', description: '', archivedAt: null, createdAt: at, updatedAt: at }], labels: [{ id: id(2), name: 'label', color: 'red', createdAt: at }], eventLabels: [], tasks: [{ id: id(3), eventId: id(1), title: ' T ', description: '', status: 'not_started', positionX: -2, positionY: 5, createdAt: at, updatedAt: at }], dependencies: [], stateChanges: [], taskComments: [] };
it('v3 preserves exact original defaults and historical bounds', () => {
  const parsed = backupEnvelopeV3Schema.parse(v3);
  expect(parsed.events[0]!.priority).toBe('medium'); expect(parsed.labels[0]!.icon).toBe('tag'); expect(parsed.tasks[0]!.statusChangedAt).toBe(at);
  expect(parsed.tasks[0]!.title).toBe(' T ');
  expect(backupEnvelopeV3Schema.safeParse({ ...v3, taskComments: [{ id: id(4), taskId: id(3), content: 'x'.repeat(1001), createdAt: at }] }).success).toBe(false);
  expect(backupEnvelopeV4Schema.safeParse(v3).success).toBe(false);
});
it('v4 requires complete arrays and rejects event-share discriminant', () => {
  const empty = { schemaVersion: 4, exportedAt: at, events: [], labels: [], eventLabels: [], tasks: [], taskLayouts: [], dependencies: [], taskStateChanges: [], comments: [], focusItems: [], eventRelations: [], taskMoves: [], operationReceipts: [] };
  expect(backupEnvelopeV4Schema.parse(empty)).toEqual(empty);
  expect(backupEnvelopeV4Schema.safeParse({ ...empty, taskMoves: undefined }).success).toBe(false);
  expect(backupEnvelopeV4Schema.safeParse({ ...empty, bundleType: 'event-share' }).success).toBe(false);
  expect(eventShareBundleSchema.safeParse(empty).success).toBe(false);
});
