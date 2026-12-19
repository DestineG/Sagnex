import { useCallback, useMemo, useSyncExternalStore, type SetStateAction } from 'react';

// A request can outlive its drawer. Keep its submitted fields visible to any
// instance editing the same key, and serialize writes against that revision.
const inFlightFields = new Map<string, object>();
export function isSavingField(key: string, field: string) {
  const snapshot = inFlightFields.get(key);
  return snapshot !== undefined && Object.hasOwn(snapshot, field);
}
export function submitInspectorDraft<T extends { baseRevision: number }>(
  key: string,
  snapshot: T,
  save: () => Promise<unknown>,
  setDraft: (action: SetStateAction<T | null>) => void,
  onSuccess: () => void,
  onError: (error: unknown) => void
) {
  if (inFlightFields.has(key)) return;
  inFlightFields.set(key, snapshot);
  void (async () => {
    try {
      const updated = await save();
      const revision =
        updated && typeof updated === 'object' && 'revision' in updated && typeof updated.revision === 'number'
          ? updated.revision
          : undefined;
      setDraft((current) => {
        if (!current || current.baseRevision !== snapshot.baseRevision) return current;
        const next = { ...current, baseRevision: revision ?? current.baseRevision };
        for (const field of Object.keys(snapshot) as Array<keyof T>) {
          if (field === 'baseRevision') continue;
          const saved =
            updated && typeof updated === 'object' && Object.hasOwn(updated, field)
              ? (Reflect.get(updated, field) ?? (field === 'dueDate' ? null : ''))
              : undefined;
          if (current[field] === snapshot[field] || current[field] === saved) delete next[field];
        }
        return Object.keys(next).length === 1 ? null : next;
      });
      onSuccess();
    } catch (error) {
      onError(error);
    } finally {
      inFlightFields.delete(key);
    }
  })();
}

// A null entry masks stale browser data when removal is denied.
const memory = new Map<string, string | null>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function read(key: string) {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
    if (sessionStorage.getItem(key) === value) memory.delete(key);
    else memory.set(key, value);
  } catch {
    memory.set(key, value);
  }
  for (const notify of listeners) notify();
}
function parse<T>(raw: string | null, fallback: T): T {
  try {
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

// The setter remains bound to the original key after unmount. Resolve functional
// updates against the latest stored draft, including edits made by a reopened drawer.
export function useInspectorDraft<T>(key: string, fallback: T) {
  const raw = useSyncExternalStore(subscribe, () => read(key));
  const value = useMemo(() => parse(raw, fallback), [raw, fallback]);
  const setValue = useCallback(
    (action: SetStateAction<T>) => {
      const before = read(key);
      const next = typeof action === 'function' ? (action as (current: T) => T)(parse(before, fallback)) : action;
      const serialized = next === fallback ? null : JSON.stringify(next);
      if (serialized !== before) write(key, serialized);
    },
    [key, fallback]
  );
  return [value, setValue] as const;
}
