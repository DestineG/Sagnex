import { z } from 'zod';
import { dueDateSchema, eventSummarySchema, taskSchema, commentSchema, stateChangeSchema, taskMoveSchema, hydratedEventRelationSchema, eventRefSchema, taskRefSchema, eventKindSchema, projectExecutionStatusSchema, eventActivityStateSchema, eventPrioritySchema, focusItemSchema, uuidSchema } from './entities.js';
export const nonNegativeIntSchema = z.number().int().nonnegative();
const references = { referencedEvents: z.array(eventRefSchema), referencedTasks: z.array(taskRefSchema) };
export const focusEventGroupSchema = z.object({ event: eventSummarySchema, focusItems: z.array(focusItemSchema), tasks: z.array(taskSchema), latestComments: z.array(commentSchema), blockers: z.array(z.object({ taskId: uuidSchema, prerequisites: z.array(taskSchema) })) });
export const upcomingDueSchema = z.object({
  asOfDate: dueDateSchema,
  total: nonNegativeIntSchema,
  overdueTotal: nonNegativeIntSchema,
  items: z.array(z.object({
    taskId: uuidSchema, eventId: uuidSchema, title: z.string(), eventTitle: z.string(),
    dueDate: dueDateSchema, status: z.enum(['not_started', 'in_progress', 'paused']),
    blockerCount: nonNegativeIntSchema,
  })).max(15),
}).refine(v => v.items.length === Math.min(v.total, 15) && v.overdueTotal <= v.total);
export type UpcomingDue = z.infer<typeof upcomingDueSchema>;
export const focusWorkspaceSchema = z.object({ upcomingDue: upcomingDueSchema.optional(), projects: z.array(focusEventGroupSchema), domainsAndCollections: z.array(focusEventGroupSchema), practices: z.array(focusEventGroupSchema), inboxEventId: uuidSchema.nullable(), readyToArchiveProjectCount: nonNegativeIntSchema, inboxPendingCount: z.number().int().nonnegative(), stalledProjectCount: z.number().int().nonnegative(), activeUnfocusedCount: z.number().int().nonnegative() });
export const briefResponseSchema = z.object({ mode: z.enum(['focus', 'all']), events: z.array(eventSummarySchema), readyTasks: z.array(taskSchema), workspace: focusWorkspaceSchema, cursor: z.string().nullable() });
const window = { since: z.string(), until: z.string(), cursor: z.string().nullable() };
export const reviewDigestResponseSchema = z.object({ ...window, ...references, completedTasks: z.array(taskSchema), comments: z.array(commentSchema), stateChanges: z.array(stateChangeSchema), moves: z.array(taskMoveSchema), readyToArchiveProjects: z.array(eventSummarySchema), stalledProjects: z.array(eventSummarySchema) });
export const timelineResponseSchema = z.object({ ...window, ...references, events: z.array(eventSummarySchema), comments: z.array(commentSchema), stateChanges: z.array(stateChangeSchema), moves: z.array(taskMoveSchema), relations: z.array(hydratedEventRelationSchema) });
export const searchResponseSchema = z.object({ ...references, query: z.string(), events: z.array(eventSummarySchema), tasks: z.array(taskSchema), comments: z.array(commentSchema), cursor: z.string().nullable() });
export const eventListResponseSchema = z.object({ events: z.array(eventSummarySchema), cursor: z.string().nullable() });
const count = z.number().int().nonnegative();
const tiers = z.object({daily: count, weekly: count, monthly: count});
const progress = z.object({lastAttemptAt:z.string().nullable(), lastSuccessAt:z.string().nullable(), uniqueCount:count, tiers});
export const webDavAutoBackupEntrySchema = z.object({
 name:z.string(), id:z.string().uuid(), createdAt:z.string().datetime(), sha256:z.string().regex(/^[a-f0-9]{64}$/),
 size:count.nullable(), etag:z.string().nullable(), tiers:z.array(z.enum(['daily','weekly','monthly'])), isNewest:z.boolean()
});
export type WebDavAutoBackupEntry = z.infer<typeof webDavAutoBackupEntrySchema>;
export const autoBackupStatusSchema = z.object({
 local:progress.extend({corruptCount:count, intervalHours:z.number().positive()}).optional(),
 webdav:progress.extend({
 state:z.enum(['unconfigured','paused_no_password','running','succeeded','partial','failed']),
 credentialSource:z.enum(['secret','env','memory','none']),
 latestStatus:z.enum(['succeeded','failed','skipped']).nullable(),
 pruneStatus:z.enum(['succeeded','failed','skipped','disabled']).nullable(),
 error:z.string().nullable(), instanceId:z.string()
 }).optional(), lastLocalBackupAt: z.string().nullable(), localFileCount: z.number().int().nonnegative(), retention: z.object({ daily: z.number().int().nonnegative(), weekly: z.number().int().nonnegative(), monthly: z.number().int().nonnegative() }), lastWebDavSync: z.object({ at: z.string(), status: z.enum(['succeeded', 'failed']), error: z.string().nullable() }).nullable() });
export type FocusEventGroup = z.infer<typeof focusEventGroupSchema>;
export type FocusWorkspace = z.infer<typeof focusWorkspaceSchema>;
export type BriefResponse = z.infer<typeof briefResponseSchema>;
export type ReviewDigestResponse = z.infer<typeof reviewDigestResponseSchema>;
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;
export type SearchResponse = z.infer<typeof searchResponseSchema>;
export type EventListResponse = z.infer<typeof eventListResponseSchema>;
export type AutoBackupStatus = z.infer<typeof autoBackupStatusSchema>;

// Accept typed client values and HTTP query strings, without coercing "false" to true.
const queryBooleanSchema = z.union([z.boolean(), z.enum(['true', 'false']).transform(v => v === 'true')]);
const queryLimitSchema = z.union([
  z.number(),
  z.string().regex(/^[0-9]+$/).transform(Number)
]).pipe(z.number().int().min(1).max(100)).default(50);
const pagination = { cursor: z.string().min(1).optional(), limit: queryLimitSchema };
const queryWindow = {
  ...pagination,
  since: z.string().datetime({ offset: true }).optional(),
  until: z.string().datetime({ offset: true }).optional()
};
const orderedWindow = (v: { since?: string; until?: string }) =>
  v.since === undefined || v.until === undefined || Date.parse(v.since) <= Date.parse(v.until);

export const listEventsQuerySchema = z.object({
  kind: eventKindSchema.optional(),
  projectExecutionStatus: projectExecutionStatusSchema.optional(),
  activityState: eventActivityStateSchema.optional(),
  priority: eventPrioritySchema.optional(),
  labelId: uuidSchema.optional(),
  archived: queryBooleanSchema.optional(),
  focused: queryBooleanSchema.optional(),
  active: queryBooleanSchema.optional(),
  search: z.string().trim().max(1000).optional(),
  preview: queryBooleanSchema.default(false),
  ...pagination
}).strict();
export const briefQuerySchema = z.object({
  mode: z.enum(['focus', 'all']).default('focus'), ...pagination
}).strict();
export const reviewQuerySchema = z.object(queryWindow).strict().refine(orderedWindow, 'since must not follow until');
export const timelineQuerySchema = z.object(queryWindow).strict().refine(orderedWindow, 'since must not follow until');
export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(1000), ...pagination
}).strict();
export type ListEventsQuery = z.input<typeof listEventsQuerySchema>;
export type BriefQuery = z.input<typeof briefQuerySchema>;
export type ReviewQuery = z.input<typeof reviewQuerySchema>;
export type TimelineQuery = z.input<typeof timelineQuerySchema>;
export type SearchQuery = z.input<typeof searchQuerySchema>;
