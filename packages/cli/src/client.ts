import type {
  BackupEnvelope,
  CopyEventInput,
  CreateDependencyInput,
  CreateEventInput,
  CreateLabelInput,
  CreateTaskCommentInput,
  CreateTaskInput,
  Dependency,
  EventGraph,
  EventPriority,
  EventStatus,
  EventSummary,
  Label,
  StateChange,
  Task,
  TaskComment,
  TransitionInput,
  UpdateEventInput,
  UpdateLayoutInput,
  UpdateTaskInput
} from '@sagnex/contracts';
import type { RawHttpResponse, Transport } from './transport.js';

export interface DataInfo {
  databasePath: string;
  backupDirectory: string | null;
  eventCount: number;
  taskCount: number;
  labelCount: number;
}

export interface ListEventsQuery {
  search?: string;
  status?: EventStatus;
  priority?: EventPriority;
  labelId?: string;
  archived?: boolean;
  active?: boolean;
  preview?: 'focused' | 'full';
}

export interface TransitionResult {
  task: Task;
  unmetDependencies: Task[];
}

export class SagnexClient {
  constructor(private readonly transport: Transport) {}

  async close(): Promise<void> {
    await this.transport.close();
  }

  async health(): Promise<{ name: string; ok: boolean }> {
    return this.transport.request('/api/health');
  }

  async dataInfo(): Promise<DataInfo> {
    return this.transport.request('/api/data/info');
  }

  async probeDestructiveGuard(): Promise<RawHttpResponse> {
    return this.transport.requestRaw('/api/events/00000000-0000-0000-0000-000000000000', {
      method: 'DELETE'
    });
  }

  async listEvents(query: ListEventsQuery = {}): Promise<EventSummary[]> {
    return this.transport.request('/api/events', {
      query: {
        search: query.search,
        status: query.status,
        priority: query.priority,
        labelId: query.labelId,
        archived: query.archived === undefined ? undefined : String(query.archived),
        active: query.active === undefined ? undefined : String(query.active),
        preview: query.preview
      }
    });
  }

  async getEvent(id: string): Promise<EventGraph> {
    return this.transport.request(`/api/events/${id}`);
  }

  async createEvent(input: CreateEventInput): Promise<EventGraph> {
    return this.transport.request('/api/events', { method: 'POST', body: input });
  }

  async updateEvent(id: string, input: UpdateEventInput): Promise<EventGraph> {
    return this.transport.request(`/api/events/${id}`, { method: 'PATCH', body: input });
  }

  async copyEvent(eventId: string, input: CopyEventInput): Promise<EventGraph> {
    return this.transport.request(`/api/events/${eventId}/copy`, { method: 'POST', body: input });
  }

  async archiveEvent(id: string): Promise<EventGraph> {
    return this.transport.request(`/api/events/${id}/archive`, { method: 'POST' });
  }

  async restoreEvent(id: string): Promise<EventGraph> {
    return this.transport.request(`/api/events/${id}/restore`, { method: 'POST' });
  }

  async createTask(eventId: string, input: CreateTaskInput): Promise<Task> {
    return this.transport.request(`/api/events/${eventId}/tasks`, { method: 'POST', body: input });
  }

  async updateTask(taskId: string, input: UpdateTaskInput): Promise<Task> {
    return this.transport.request(`/api/tasks/${taskId}`, { method: 'PATCH', body: input });
  }

  async deleteTask(taskId: string): Promise<void> {
    await this.transport.request(`/api/tasks/${taskId}`, { method: 'DELETE' });
  }

  async updateLayout(eventId: string, input: UpdateLayoutInput): Promise<void> {
    await this.transport.request(`/api/events/${eventId}/layout`, { method: 'PATCH', body: input });
  }

  async createDependency(eventId: string, input: CreateDependencyInput): Promise<Dependency> {
    return this.transport.request(`/api/events/${eventId}/dependencies`, { method: 'POST', body: input });
  }

  async deleteDependency(id: string): Promise<void> {
    await this.transport.request(`/api/dependencies/${id}`, { method: 'DELETE' });
  }

  async transitionTask(taskId: string, input: TransitionInput): Promise<TransitionResult> {
    return this.transport.request(`/api/tasks/${taskId}/transition`, { method: 'POST', body: input });
  }

  async getTaskHistory(taskId: string): Promise<StateChange[]> {
    return this.transport.request(`/api/tasks/${taskId}/history`);
  }

  async listTaskComments(taskId: string): Promise<TaskComment[]> {
    return this.transport.request(`/api/tasks/${taskId}/comments`);
  }

  async createTaskComment(taskId: string, input: CreateTaskCommentInput): Promise<TaskComment> {
    return this.transport.request(`/api/tasks/${taskId}/comments`, { method: 'POST', body: input });
  }

  async listLabels(): Promise<Label[]> {
    return this.transport.request('/api/labels');
  }

  async createLabel(input: CreateLabelInput): Promise<Label> {
    return this.transport.request('/api/labels', { method: 'POST', body: input });
  }

  async exportBackup(): Promise<BackupEnvelope> {
    return this.transport.request('/api/backups/export');
  }
}
