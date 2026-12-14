import type { EventSummary, Task } from '@sagnex/contracts';
import type { SagnexClient } from './client.js';
import { CliError } from './config.js';
import { shortId } from './graph.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID_RE = /^[0-9a-f-]{4,36}$/i;

export interface ResolvedTaskMatch {
  task: Task;
  event: EventSummary;
}

export function matchEvents(events: readonly EventSummary[], rawQuery: string): EventSummary {
  const query = rawQuery.trim();
  const lower = query.toLocaleLowerCase();

  if (UUID_RE.test(query)) {
    const exact = events.find((e) => e.id.toLocaleLowerCase() === lower);
    if (exact) return exact;
    throw new CliError(`未找到事件: ${query}`, 1, 'EVENT_NOT_FOUND', { query });
  }

  if (SHORT_ID_RE.test(query)) {
    const prefixMatches = events.filter((e) => e.id.toLocaleLowerCase().startsWith(lower));
    if (prefixMatches.length === 1) return prefixMatches[0]!;
    if (prefixMatches.length > 1) {
      throw new CliError(
        formatAmbiguousEvents(query, prefixMatches),
        1,
        'AMBIGUOUS_EVENT',
        { query, candidates: prefixMatches.map(eventCandidate) }
      );
    }
  }

  const exactTitle = events.filter((e) => e.title.trim().toLocaleLowerCase() === lower);
  if (exactTitle.length === 1) return exactTitle[0]!;
  if (exactTitle.length > 1) {
    throw new CliError(
      formatAmbiguousEvents(query, exactTitle),
      1,
      'AMBIGUOUS_EVENT',
      { query, candidates: exactTitle.map(eventCandidate) }
    );
  }

  const fuzzy = events.filter((e) => e.title.toLocaleLowerCase().includes(lower));
  if (fuzzy.length === 1) return fuzzy[0]!;
  if (fuzzy.length > 1) {
    throw new CliError(
      formatAmbiguousEvents(query, fuzzy),
      1,
      'AMBIGUOUS_EVENT',
      { query, candidates: fuzzy.map(eventCandidate) }
    );
  }

  throw new CliError(`未找到匹配 "${query}" 的事件`, 1, 'EVENT_NOT_FOUND', { query });
}

export function matchTasks(
  entries: readonly ResolvedTaskMatch[],
  rawQuery: string
): ResolvedTaskMatch {
  const query = rawQuery.trim();
  const lower = query.toLocaleLowerCase();

  if (UUID_RE.test(query)) {
    const exact = entries.find((item) => item.task.id.toLocaleLowerCase() === lower);
    if (exact) return exact;
    throw new CliError(`未找到任务: ${query}`, 1, 'TASK_NOT_FOUND', { query });
  }

  if (SHORT_ID_RE.test(query)) {
    const prefixMatches = entries.filter((item) => item.task.id.toLocaleLowerCase().startsWith(lower));
    if (prefixMatches.length === 1) return prefixMatches[0]!;
    if (prefixMatches.length > 1) {
      throw new CliError(
        formatAmbiguousTasks(query, prefixMatches),
        1,
        'AMBIGUOUS_TASK',
        { query, candidates: prefixMatches.map(taskCandidate) }
      );
    }
  }

  const exactTitle = entries.filter((item) => item.task.title.trim().toLocaleLowerCase() === lower);
  if (exactTitle.length === 1) return exactTitle[0]!;
  if (exactTitle.length > 1) {
    throw new CliError(
      formatAmbiguousTasks(query, exactTitle),
      1,
      'AMBIGUOUS_TASK',
      { query, candidates: exactTitle.map(taskCandidate) }
    );
  }

  const fuzzy = entries.filter((item) => item.task.title.toLocaleLowerCase().includes(lower));
  if (fuzzy.length === 1) return fuzzy[0]!;
  if (fuzzy.length > 1) {
    throw new CliError(
      formatAmbiguousTasks(query, fuzzy),
      1,
      'AMBIGUOUS_TASK',
      { query, candidates: fuzzy.map(taskCandidate) }
    );
  }

  throw new CliError(`未找到匹配 "${query}" 的任务`, 1, 'TASK_NOT_FOUND', { query });
}

function eventCandidate(event: EventSummary) {
  return {
    shortId: shortId(event.id),
    id: event.id,
    title: event.title,
    status: event.status,
    archived: event.archivedAt !== null
  };
}

function taskCandidate(match: ResolvedTaskMatch) {
  return {
    shortId: shortId(match.task.id),
    id: match.task.id,
    title: match.task.title,
    status: match.task.status,
    eventShortId: shortId(match.event.id),
    eventId: match.event.id,
    eventTitle: match.event.title
  };
}

function formatAmbiguousEvents(query: string, matches: readonly EventSummary[]): string {
  const lines = [`匹配 "${query}" 的事件有 ${matches.length} 个，请使用短 ID 或更精确的标题:`];
  for (const e of matches) {
    lines.push(`  - [${shortId(e.id)}] ${e.title} (${e.status}${e.archivedAt ? ', archived' : ''})`);
  }
  return lines.join('\n');
}

function formatAmbiguousTasks(query: string, matches: readonly ResolvedTaskMatch[]): string {
  const lines = [`匹配 "${query}" 的任务有 ${matches.length} 个，请使用短 ID 或 --event 指定事件:`];
  for (const m of matches) {
    lines.push(`  - [${shortId(m.task.id)}] ${m.task.title} (${m.task.status}) — 所属事件: ${m.event.title} [${shortId(m.event.id)}]`);
  }
  return lines.join('\n');
}

export async function resolveEvent(
  client: SagnexClient,
  query: string,
  options: { archived?: boolean } = {}
): Promise<EventSummary> {
  const events = await client.listEvents({ archived: options.archived });
  return matchEvents(events, query);
}

export async function resolveTask(
  client: SagnexClient,
  query: string,
  options: { eventQuery?: string; includeArchived?: boolean } = {}
): Promise<ResolvedTaskMatch> {
  const events = await client.listEvents({
    archived: options.includeArchived ? undefined : false,
    preview: 'full'
  });

  let scopedEvents = events;
  if (options.eventQuery) {
    const targetEvent = matchEvents(events, options.eventQuery);
    scopedEvents = [targetEvent];
  }

  const entries: ResolvedTaskMatch[] = [];
  for (const event of scopedEvents) {
    for (const task of event.previewTasks) {
      entries.push({ task, event });
    }
  }
  return matchTasks(entries, query);
}
