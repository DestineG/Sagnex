import type {
  ApiErrorCode,
  ArchiveTaskInput,
  AutoBackupStatus, WebDavAutoBackupEntry,
  BackupEnvelope,
  BatchCreateCommentsInput,
  BriefQuery,
  BriefResponse,
  Comment,
  CommentKind,
  CopyEventInput,
  CreateCommentInput,
  CreateDependencyInput,
  CreateEventInput,
  CreateLabelInput,
  CreateTaskInput,
  Dependency,
  EventActivityState,
  EventGraph,
  EventKind,
  EventListResponse,
  EventRelationKind,
  EventShareBundle,
  FocusWorkspace,
  HydratedEventRelation,
  Label,
  ListEventsQuery,
  MoveTasksApplyInput,
  MoveTasksApplyResult,
  MoveTasksPreviewInput,
  MoveTasksPreviewResult,
  PlanEventInput,
  PlanEventResult,
  ProjectExecutionStatus,
  RemoveFocusInput,
  RetireDependencyInput,
  ReviewDigestResponse,
  ReviewQuery,
  SearchQuery,
  SearchResponse,
  SetFocusInput,
  SetRelationInput,
  StateChange,
  Task,
  TaskDetail,
  TaskStatus,
  TimelineQuery,
  TimelineResponse,
  TransitionTaskInput,
  TransitionTaskResult,
  UpdateEventInput,
  UpdateLabelInput,
  UpdateLayoutInput, LayoutActionInput, LayoutActionResult,
  UpdateTaskInput
} from '@sagnex/contracts';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: ApiErrorCode | string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
  email: string | null;
  expiresAt: string | null;
}

export interface DataInfo {
  databasePath: string;
  backupDirectory: string | null;
  eventCount: number;
  taskCount: number;
  labelCount: number;
  autoBackup?: AutoBackupStatus;
}

export interface WebDavConfig {
  endpoint: string;
  username: string;
  remotePath: string;
  passwordSet: boolean;
  credentialSource: 'secret'|'env'|'memory'|'none';
}

export interface WebDavBackupEntry {
  name: string;
  modifiedAt: string | null;
  size: number | null;
  isLatest: boolean;
}

function buildQuery(params?: Record<string, string | number | boolean | undefined | null>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

function parseErrorPayload(payload: unknown): { code?: string; message: string; details?: Record<string, unknown> } {
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (obj.error && typeof obj.error === 'object') {
      const err = obj.error as Record<string, unknown>;
      return {
        code: typeof err.code === 'string' ? err.code : undefined,
        message: typeof err.message === 'string' ? err.message : '请求失败',
        details: err.details && typeof err.details === 'object' ? (err.details as Record<string, unknown>) : undefined
      };
    }
    return {
      code: typeof obj.code === 'string' ? obj.code : undefined,
      message: typeof obj.message === 'string' ? obj.message : '请求失败',
      details: obj.details && typeof obj.details === 'object' ? (obj.details as Record<string, unknown>) : undefined
    };
  }
  return { message: '请求失败' };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers
  });
  if (!response.ok) {
    const raw = await response.json().catch(() => null);
    const parsed = parseErrorPayload(raw);
    if (response.status === 401) window.dispatchEvent(new Event('sagnex:auth-expired'));
    throw new ApiError(parsed.message, response.status, parsed.code, parsed.details);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const json = (value: unknown): RequestInit => ({ body: JSON.stringify(value) });

export const api = {
  // Auth
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  requestLoginCode: (email: string) => request<{ ok: true; expiresAt: string }>('/api/auth/request-code', { method: 'POST', ...json({ email }) }),
  verifyLoginCode: (email: string, code: string) => request<AuthStatus>('/api/auth/verify', { method: 'POST', ...json({ email, code }) }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),

  // Focus (L2 Working Set)
  getFocus: () => request<FocusWorkspace>('/api/focus'),
  setFocus: (input: SetFocusInput, idempotencyKey?: string) => request<{ workspace: FocusWorkspace; changed: boolean }>('/api/focus', { method: 'PUT', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),
  removeFocus: (input: RemoveFocusInput, idempotencyKey?: string) => request<{ workspace: FocusWorkspace; removedCount: number }>('/api/focus/remove', { method: 'POST', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),

  // Events
  listEvents: (query?: ListEventsQuery) => request<EventListResponse>(`/api/events${buildQuery(query as Record<string, string | number | boolean | undefined>)}`),
  getEvent: (id: string) => request<EventGraph>(`/api/events/${id}`),
  createEvent: (input: CreateEventInput) => request<EventGraph>('/api/events', { method: 'POST', ...json(input) }),
  planEvent: (input: PlanEventInput) => request<PlanEventResult>('/api/events/plan', { method: 'POST', ...json(input) }),
  copyEvent: (eventId: string, input: CopyEventInput) => request<EventGraph>(`/api/events/${eventId}/copy`, { method: 'POST', ...json(input) }),
  updateEvent: (id: string, input: UpdateEventInput) => request<EventGraph>(`/api/events/${id}`, { method: 'PATCH', ...json(input) }),
  archiveEvent: (id: string, input?: { summary?: string | null; expectedRevision?: number }) =>
    request<EventGraph>(`/api/events/${id}/archive`, { method: 'POST', ...(input ? json(input) : {}) }),
  restoreEvent: (id: string, input?: { expectedRevision?: number }) =>
    request<EventGraph>(`/api/events/${id}/restore`, { method: 'POST', ...(input ? json(input) : {}) }),
  deleteEvent: (id: string) => request<void>(`/api/events/${id}`, { method: 'DELETE' }),
  layoutAction: (eventId:string,input:LayoutActionInput)=>request<LayoutActionResult>(`/api/events/${eventId}/layout/actions`,{method:'POST',...json(input)}),
  updateLayout: (eventId: string, input: UpdateLayoutInput) => request<void>(`/api/events/${eventId}/layout`, { method: 'PATCH', ...json(input) }),
  exportEvent: (id: string) => request<EventShareBundle>(`/api/events/${id}/export`),

  // Tasks & Lossless Move
  createTask: (eventId: string, input: CreateTaskInput) => request<Task>(`/api/events/${eventId}/tasks`, { method: 'POST', ...json(input) }),
  createSuccessorTask: (sourceTaskId: string, input: CreateTaskInput, idempotencyKey?: string) => request<{ task: Task; dependency: Dependency }>(`/api/tasks/${sourceTaskId}/successors`, { method: 'POST', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),
  getTask: (taskId: string) => request<TaskDetail>(`/api/tasks/${taskId}`),
  updateTask: (taskId: string, input: UpdateTaskInput) => request<Task>(`/api/tasks/${taskId}`, { method: 'PATCH', ...json(input) }),
  archiveTask: (taskId: string, input: ArchiveTaskInput = { archived: true }, idempotencyKey?: string) => request<Task>(`/api/tasks/${taskId}/archive`, { method: 'POST', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),
  transitionTask: (taskId: string, input: TransitionTaskInput, idempotencyKey?: string) => request<TransitionTaskResult>(`/api/tasks/${taskId}/transition`, { method: 'POST', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),
  getTaskHistory: (taskId: string) => request<StateChange[]>(`/api/tasks/${taskId}/history`),
  previewMoveTasks: (input: MoveTasksPreviewInput) => request<MoveTasksPreviewResult>('/api/tasks/move/preview', { method: 'POST', ...json(input) }),
  applyMoveTasks: (input: MoveTasksApplyInput) => request<MoveTasksApplyResult>('/api/tasks/move/apply', { method: 'POST', ...json(input) }),

  // Dependencies
  createDependency: (eventId: string, input: CreateDependencyInput, idempotencyKey?: string) => request<Dependency>(`/api/events/${eventId}/dependencies`, { method: 'POST', ...json(input), headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined }),
  retireDependency: (id: string, input: RetireDependencyInput) => request<Dependency>(`/api/dependencies/${id}/retire`, { method: 'POST', ...json(input) }),
  deleteDependency: (id: string, input?: { retirementReason?: string; expectedRevision?: number }) =>
    request<Dependency>(`/api/dependencies/${id}`, { method: 'DELETE', ...(input ? json(input) : {}) }),

  // Comments (Unified Event + Task)
  createComment: (input: CreateCommentInput) => request<Comment>('/api/comments', { method: 'POST', ...json(input) }),
  batchCreateComments: (input: BatchCreateCommentsInput) => request<{ comments: Comment[]; operationKey: string | null }>('/api/comments/batch', { method: 'POST', ...json(input) }),
  listEventComments: (eventId: string) => request<Comment[]>(`/api/events/${eventId}/comments`),
  listTaskComments: (taskId: string) => request<Comment[]>(`/api/tasks/${taskId}/comments`),
  deleteComment: (id: string) => request<void>(`/api/comments/${id}`, { method: 'DELETE' }),

  // Event Relations
  setRelation: (input: SetRelationInput) => request<HydratedEventRelation>('/api/relations', { method: 'POST', ...json(input) }),
  deleteRelation: (id: string) => request<void>(`/api/relations/${id}`, { method: 'DELETE' }),

  // Bounded Read Models
  getBrief: (query?: BriefQuery) => request<BriefResponse>(`/api/brief${buildQuery(query as Record<string, string | number | boolean | undefined>)}`),
  getReview: (query?: ReviewQuery) => request<ReviewDigestResponse>(`/api/review${buildQuery(query as Record<string, string | number | boolean | undefined>)}`),
  getTimeline: (query?: TimelineQuery) => request<TimelineResponse>(`/api/timeline${buildQuery(query as Record<string, string | number | boolean | undefined>)}`),
  search: (query: SearchQuery) => request<SearchResponse>(`/api/search${buildQuery(query as Record<string, string | number | boolean | undefined>)}`),

  // Labels
  listLabels: () => request<Label[]>('/api/labels'),
  createLabel: (input: CreateLabelInput) => request<Label>('/api/labels', { method: 'POST', ...json(input) }),
  updateLabel: (id: string, input: UpdateLabelInput) => request<Label>(`/api/labels/${id}`, { method: 'PATCH', ...json(input) }),
  deleteLabel: (id: string) => request<void>(`/api/labels/${id}`, { method: 'DELETE' }),

  // Data, Backups & Auto-backup
  dataInfo: () => request<DataInfo>('/api/data/info'),
  getAutoBackupStatus: () => request<AutoBackupStatus>('/api/backups/auto-status'),
  runAutoBackup: () => request<AutoBackupStatus>('/api/backups/auto-run', { method: 'POST' }),
  exportBackup: () => request<BackupEnvelope>('/api/backups/export'),
  importBackup: (data: unknown) => request<{ backupPath: string | null }>('/api/backups/import', { method: 'POST', ...json(data) }),
  getWebDavConfig: () => request<WebDavConfig | null>('/api/webdav/config'),
  saveWebDavConfig: (input: { endpoint: string; username: string; password?: string; remotePath: string }) => request<WebDavConfig>('/api/webdav/config', { method: 'PUT', ...json(input) }),
  testWebDav: () => request<{ ok: true }>('/api/webdav/test', { method: 'POST' }),
  pushLatestWebDav: () => request<WebDavBackupEntry>('/api/webdav/backups/latest', { method: 'POST' }),
  createNamedWebDav: (name: string) => request<WebDavBackupEntry>('/api/webdav/backups/named', { method: 'POST', ...json({ name }) }),
  listWebDavAutoBackups: () => request<WebDavAutoBackupEntry[]>('/api/webdav/auto-backups'),
  downloadWebDavAutoBackup: (name:string) => request<BackupEnvelope>('/api/webdav/auto-backups/'+encodeURIComponent(name)),
  restoreWebDavAutoBackup: (name:string) => request<{backupPath:string|null}>('/api/webdav/auto-backups/'+encodeURIComponent(name)+'/restore',{method:'POST'}),
  listWebDavBackups: () => request<WebDavBackupEntry[]>('/api/webdav/backups'),
  downloadWebDavBackup: (name: string) => request<BackupEnvelope>(`/api/webdav/backups/${encodeURIComponent(name)}`),
  restoreWebDavBackup: (name: string) => request<{ backupPath: string | null }>(`/api/webdav/backups/${encodeURIComponent(name)}/restore`, { method: 'POST' }),
  deleteWebDavBackup: (name: string) => request<void>(`/api/webdav/backups/${encodeURIComponent(name)}`, { method: 'DELETE' })
};

export function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  downloadBlob(filename, blob);
}

export function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export const eventKindText: Record<EventKind, string> = {
  project: '阶段战役',
  domain: '能力领域',
  practice: '持续修炼',
  collection: '清单收纳'
};

export const eventKindShortText: Record<EventKind, string> = {
  project: '战役',
  domain: '领域',
  practice: '修炼',
  collection: '清单'
};

export const projectStatusText: Record<ProjectExecutionStatus, string> = {
  planning: '规划中',
  ready: '待开始',
  in_progress: '进行中',
  paused: '已暂停',
  stalled: '待推进',
  completed: '已完成'
};

export const activityStateText: Record<EventActivityState, string> = {
  active: '活跃中',
  idle: '静置中'
};

export const taskStatusText: Record<TaskStatus, string> = {
  not_started: '未开始',
  in_progress: '进行中',
  paused: '已暂停',
  completed: '已完成'
};

export const commentKindText: Record<CommentKind, string> = {
  note: '进展',
  decision: '决策',
  milestone: '里程碑'
};

export const relationKindText: Record<EventRelationKind, string> = {
  follows: '演进自',
  contributes_to: '反哺'
};

export function getEventStatusLabel(event: {
  kind: EventKind;
  projectExecutionStatus: ProjectExecutionStatus | null;
  activityState: EventActivityState;
  archivedAt: string | null;
}): { label: string; toneClass: string } {
  if (event.archivedAt) return { label: '已归档', toneClass: 'status-archived' };
  if (event.kind === 'project' && event.projectExecutionStatus) {
    return {
      label: projectStatusText[event.projectExecutionStatus],
      toneClass: `status-${event.projectExecutionStatus}`
    };
  }
  return {
    label: activityStateText[event.activityState],
    toneClass: `status-${event.activityState}`
  };
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
}

export function formatShortDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(value));
}

export function formatStatusDate(value: string) {
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function exportStamp() {
  const date = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}
