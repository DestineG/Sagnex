import type { EventSummary, Task } from '@sagnex/contracts';
import type { SagnexClient } from './client.js';
export const isUuid = (value: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export class ResolutionError extends Error {
  constructor(public readonly code: 'NOT_FOUND' | 'AMBIGUOUS', public readonly candidates: readonly { id: string; title: string }[], query: string) {
    super(`${code}: ${query}${candidates.map(c => `\n[${c.id}] ${c.title}`).join('')}`);
  }
}
export function resolveEntity<T extends { id: string; title: string }>(entities: readonly T[], raw: string): T {
  const query = raw.trim().toLowerCase();
  const matches = !query ? [] : entities.filter(e => isUuid(query) ? e.id.toLowerCase() === query : /^[0-9a-f]{8}$/i.test(query) ? e.id.toLowerCase().startsWith(query) : e.title.toLowerCase().includes(query));
  const unique = [...new Map(matches.map(e => [e.id, e])).values()];
  if (unique.length !== 1) throw new ResolutionError(unique.length ? 'AMBIGUOUS' : 'NOT_FOUND', unique, raw);
  return unique[0]!;
}
async function allEvents(client: SagnexClient): Promise<EventSummary[]> {
  const events: EventSummary[] = [];
  // Both scopes are explicit: servers may default to only live events.
  for (const archived of [false, true]) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await client.listEvents({ archived, cursor, limit: 100 });
      events.push(...page.events);
      cursor = page.cursor ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error('Repeated pagination cursor');
      if (cursor) seen.add(cursor);
    } while (cursor);
  }
  return [...new Map(events.map(e => [e.id, e])).values()];
}
export async function resolveEvent(client: SagnexClient, query: string): Promise<EventSummary> {
  if (isUuid(query)) return client.getEvent(query);
  return resolveEntity(await allEvents(client), query);
}
export async function resolveTask(client: SagnexClient, query: string, eventQuery?: string): Promise<{ task: Task; event: EventSummary }> {
  if (isUuid(query)) {
    const detail = await client.getTask(query);
    if (eventQuery && (await resolveEvent(client, eventQuery)).id !== detail.task.eventId) throw new ResolutionError('NOT_FOUND', [], query);
    return detail;
  }
  const events = eventQuery ? [await resolveEvent(client, eventQuery)] : await allEvents(client);
  const entries: { task: Task; event: EventSummary }[] = [];
  for (const event of events) for (const task of (await client.getEvent(event.id)).tasks) entries.push({ task, event });
  const task = resolveEntity(entries.map(e => e.task), query);
  return entries.find(e => e.task.id === task.id)!;
}
