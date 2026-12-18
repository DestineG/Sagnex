import type * as C from '@sagnex/contracts';
import { FetchTransport, type Transport, type RequestOptions } from './transport.js';
export type WriteOptions = Pick<C.WriteOptions, 'idempotencyKey'>;
export interface AuthStatus { authRequired: boolean; authenticated: boolean; email: string | null; expiresAt: string | null }
export interface DataInfo { databasePath: string; backupDirectory: string | null; eventCount: number; taskCount: number; labelCount: number; autoBackup: C.AutoBackupStatus }
export interface WebDavConfigInput { endpoint: string; username: string; password?: string; remotePath: string }
export interface WebDavConfigView { endpoint: string; username: string; remotePath: string; passwordSet: boolean }
export interface WebDavBackupEntry { name: string; modifiedAt: string | null; size: number | null; isLatest: boolean }
const id = encodeURIComponent;
export class SagnexClient {
  constructor(private readonly transport: Transport = new FetchTransport()) {}
  close() { return this.transport.close(); }
  private read<T>(path: string, query?: RequestOptions['query']): Promise<T> { return this.transport.request(path, { query }); }
  private write<T>(path: string, method: RequestOptions['method'], body: unknown, options?: WriteOptions): Promise<T> {
    if (options?.idempotencyKey !== undefined && !options.idempotencyKey.trim()) throw new Error('Idempotency key must not be empty');
    return this.transport.request(path, { method, body, headers: options?.idempotencyKey === undefined ? undefined : { 'Idempotency-Key': options.idempotencyKey } });
  }
  health() { return this.read<{ status: 'ok'; service: 'sagnex'; version: 12 }>('/api/health'); }
  authStatus() { return this.read<AuthStatus>('/api/auth/status'); }
  requestAuthCode(email: string, options?: WriteOptions) { return this.write<{ ok: true; expiresAt: string }>('/api/auth/request-code', 'POST', { email }, options); }
  verifyAuth(email: string, code: string, options?: WriteOptions) { return this.write<AuthStatus>('/api/auth/verify', 'POST', { email, code }, options); }
  logout(options?: WriteOptions) { return this.write<{ ok: true }>('/api/auth/logout', 'POST', undefined, options); }
  listEvents(query: C.ListEventsQuery = {}) { return this.read<C.EventListResponse>('/api/events', query); }
  getEvent(eventId: string) { return this.read<C.EventGraph>(`/api/events/${id(eventId)}`); }
  createEvent(input: C.CreateEventInput, options?: WriteOptions) { return this.write<C.EventGraph>('/api/events', 'POST', input, options); }
  updateEvent(eventId: string, input: C.UpdateEventInput, options?: WriteOptions) { return this.write<C.EventGraph>(`/api/events/${id(eventId)}`, 'PATCH', input, options); }
  archiveEvent(eventId: string, input: { summary?: string | null; expectedRevision?: number } = {}, options?: WriteOptions) { return this.write<C.EventGraph>(`/api/events/${id(eventId)}/archive`, 'POST', input, options); }
  restoreEvent(eventId: string, input: { expectedRevision?: number } = {}, options?: WriteOptions) { return this.write<C.EventGraph>(`/api/events/${id(eventId)}/restore`, 'POST', input, options); }
  copyEvent(eventId: string, input: C.CopyEventInput, options?: WriteOptions) { return this.write<C.EventGraph>(`/api/events/${id(eventId)}/copy`, 'POST', input, options); }
  planEvent(input: C.PlanEventInput, options?: WriteOptions) { return this.write<C.PlanEventResult>('/api/events/plan', 'POST', input, options); }
  layoutAction(eventId: string, input: C.LayoutActionInput, options?: WriteOptions) { return this.write<C.LayoutActionResult>(`/api/events/${id(eventId)}/layout/actions`, 'POST', input, options); }
  updateLayout(eventId: string, input: C.UpdateLayoutInput, options?: WriteOptions) { return this.write<void>(`/api/events/${id(eventId)}/layout`, 'PATCH', input, options); }
  exportEvent(eventId: string) { return this.read<C.EventShareBundle>(`/api/events/${id(eventId)}/export`); }
  getTask(taskId: string) { return this.read<C.TaskDetail>(`/api/tasks/${id(taskId)}`); }
  createTask(eventId: string, input: C.CreateTaskInput, options?: WriteOptions) { return this.write<C.Task>(`/api/events/${id(eventId)}/tasks`, 'POST', input, options); }
  createSuccessor(taskId: string, input: C.CreateTaskInput, options?: WriteOptions) { return this.write<{ task: C.Task; dependency: C.Dependency }>(`/api/tasks/${id(taskId)}/successors`, 'POST', input, options); }
  updateTask(taskId: string, input: C.UpdateTaskInput, options?: WriteOptions) { return this.write<C.Task>(`/api/tasks/${id(taskId)}`, 'PATCH', input, options); }
  archiveTask(taskId: string, input: C.ArchiveTaskInput = {}, options?: WriteOptions) { return this.write<C.Task>(`/api/tasks/${id(taskId)}/archive`, 'POST', input, options); }
  transitionTask(taskId: string, input: C.TransitionTaskInput, options?: WriteOptions) { return this.write<C.TransitionTaskResult>(`/api/tasks/${id(taskId)}/transition`, 'POST', input, options); }
  getTaskHistory(taskId: string) { return this.read<C.StateChange[]>(`/api/tasks/${id(taskId)}/history`); }
  movePreview(input: C.MoveTasksPreviewInput, options?: WriteOptions) { return this.write<C.MoveTasksPreviewResult>('/api/tasks/move/preview', 'POST', input, options); }
  moveApply(input: C.MoveTasksApplyInput, options?: WriteOptions) { return this.write<C.MoveTasksApplyResult>('/api/tasks/move/apply', 'POST', input, options); }
  createDependency(eventId: string, input: C.CreateDependencyInput, options?: WriteOptions) { return this.write<C.Dependency>(`/api/events/${id(eventId)}/dependencies`, 'POST', input, options); }
  retireDependency(dependencyId: string, input: C.RetireDependencyInput, options?: WriteOptions) { return this.write<C.Dependency>(`/api/dependencies/${id(dependencyId)}/retire`, 'POST', input, options); }
  createComment(input: C.CreateCommentInput, options?: WriteOptions) { return this.write<C.Comment>('/api/comments', 'POST', input, options); }
  batchCreateComments(input: C.BatchCreateCommentsInput, options?: WriteOptions) { return this.write<{ comments: C.Comment[]; operationKey: string | null }>('/api/comments/batch', 'POST', input, options); }
  listEventComments(eventId: string) { return this.read<C.Comment[]>(`/api/events/${id(eventId)}/comments`); }
  listTaskComments(taskId: string) { return this.read<C.Comment[]>(`/api/tasks/${id(taskId)}/comments`); }
  getWorkspace() { return this.read<C.FocusWorkspace>('/api/focus'); }
  setFocus(input: C.SetFocusInput, options?: WriteOptions) { return this.write<{ workspace: C.FocusWorkspace; changed: boolean }>('/api/focus', 'PUT', input, options); }
  removeFocus(input: C.RemoveFocusInput, options?: WriteOptions) { return this.write<{ workspace: C.FocusWorkspace; removedCount: number }>('/api/focus/remove', 'POST', input, options); }
  setRelation(input: C.SetRelationInput, options?: WriteOptions) { return this.write<C.HydratedEventRelation>('/api/relations', 'POST', input, options); }
  removeRelation(relationId: string, options?: WriteOptions) { return this.write<void>(`/api/relations/${id(relationId)}`, 'DELETE', undefined, options); }
  brief(query: C.BriefQuery = {}) { return this.read<C.BriefResponse>('/api/brief', query); }
  review(query: C.ReviewQuery = {}) { return this.read<C.ReviewDigestResponse>('/api/review', query); }
  timeline(query: C.TimelineQuery = {}) { return this.read<C.TimelineResponse>('/api/timeline', query); }
  search(query: C.SearchQuery) { return this.read<C.SearchResponse>('/api/search', query); }
  listLabels() { return this.read<C.Label[]>('/api/labels'); }
  createLabel(input: C.CreateLabelInput, options?: WriteOptions) { return this.write<C.Label>('/api/labels', 'POST', input, options); }
  updateLabel(labelId: string, input: Partial<C.CreateLabelInput>, options?: WriteOptions) { return this.write<C.Label>(`/api/labels/${id(labelId)}`, 'PATCH', input, options); }
  deleteLabel(labelId: string, options?: WriteOptions) { return this.write<void>(`/api/labels/${id(labelId)}`, 'DELETE', undefined, options); }
  dataInfo() { return this.read<DataInfo>('/api/data/info'); }
  autoBackupStatus() { return this.read<C.AutoBackupStatus>('/api/backups/auto-status'); }
  runAutoBackup(options?: WriteOptions) { return this.write<C.AutoBackupStatus>('/api/backups/auto-run', 'POST', undefined, options); }
  exportBackup() { return this.read<C.BackupEnvelope>('/api/backups/export'); }
  // Explicit administrative routes. Bearer authorization remains server-owned;
  // these are intentionally never registered by MCP or exposed by the CLI.
  deleteEvent(eventId: string, options?: WriteOptions) { return this.write<void>(`/api/events/${id(eventId)}`, 'DELETE', undefined, options); }
  deleteTask(taskId: string, options?: WriteOptions) { return this.write<void>(`/api/tasks/${id(taskId)}`, 'DELETE', undefined, options); }
  deleteComment(commentId: string, options?: WriteOptions) { return this.write<void>(`/api/comments/${id(commentId)}`, 'DELETE', undefined, options); }
  deleteLegacyTaskComment(commentId: string, options?: WriteOptions) { return this.write<void>(`/api/task-comments/${id(commentId)}`, 'DELETE', undefined, options); }
  deleteDependency(dependencyId: string, input: Partial<C.RetireDependencyInput> = {}, options?: WriteOptions) { return this.write<C.Dependency>(`/api/dependencies/${id(dependencyId)}`, 'DELETE', input, options); }
  importBackup(input: C.BackupEnvelopeV3 | C.BackupEnvelopeV4, options?: WriteOptions) { return this.write<{ backupPath: string | null }>('/api/backups/import', 'POST', input, options); }
  getWebDavConfig() { return this.read<WebDavConfigView | null>('/api/webdav/config'); }
  setWebDavConfig(input: WebDavConfigInput, options?: WriteOptions) { return this.write<WebDavConfigView>('/api/webdav/config', 'PUT', input, options); }
  testWebDav(options?: WriteOptions) { return this.write<{ ok: true }>('/api/webdav/test', 'POST', undefined, options); }
  listWebDavBackups() { return this.read<WebDavBackupEntry[]>('/api/webdav/backups'); }
  getWebDavBackup(name: string) { return this.read<C.BackupEnvelopeV3 | C.BackupEnvelopeV4>(`/api/webdav/backups/${id(name)}`); }
  pushLatestWebDavBackup(options?: WriteOptions) { return this.write<WebDavBackupEntry>('/api/webdav/backups/latest', 'POST', undefined, options); }
  createNamedWebDavBackup(name: string, options?: WriteOptions) { return this.write<WebDavBackupEntry>('/api/webdav/backups/named', 'POST', { name }, options); }
  restoreWebDavBackup(name: string, options?: WriteOptions) { return this.write<{ backupPath: string | null }>(`/api/webdav/backups/${id(name)}/restore`, 'POST', undefined, options); }
  deleteWebDavBackup(name: string, options?: WriteOptions) { return this.write<void>(`/api/webdav/backups/${id(name)}`, 'DELETE', undefined, options); }
  probeDestructiveGuard(entity: 'tasks' | 'events' = 'tasks') { return this.transport.requestRaw(`/api/${entity}/00000000-0000-0000-0000-000000000000`, { method: 'DELETE' }); }
}
