// Local offline draft queue so site engineers never lose entries when mobile 4G drops.
import { ApiError } from "./forms-common";
import type { SiteIssueInput, SiteIssueRow } from "./site-issues-schema";

const STORAGE_KEY = "variqo_offline_queue_v1";
let memoryQueue: QueuedIssueDraft[] = [];

export interface QueuedIssueDraft {
  readonly queued_at: string;
  readonly entry: SiteIssueInput;
}

function readStorage(): Storage | null {
  try {
    return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadOfflineQueue(): QueuedIssueDraft[] {
  const store = readStorage();
  if (store === null) return [...memoryQueue];
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedIssueDraft[]) : [];
  } catch {
    return [...memoryQueue];
  }
}

function saveOfflineQueue(items: readonly QueuedIssueDraft[]): void {
  memoryQueue = [...items];
  const store = readStorage();
  if (store === null) return;
  if (items.length === 0) {
    store.removeItem(STORAGE_KEY);
    return;
  }
  store.setItem(STORAGE_KEY, JSON.stringify(items));
}

export function clearOfflineQueue(): void {
  saveOfflineQueue([]);
}

export function enqueueOfflineIssue(entry: SiteIssueInput): number {
  const queue = loadOfflineQueue();
  queue.push({ queued_at: new Date().toISOString(), entry });
  saveOfflineQueue(queue);
  return queue.length;
}

export function isOfflineNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  return err instanceof TypeError;
}

export async function flushOfflineQueue(
  saveFn: (entry: SiteIssueInput) => Promise<SiteIssueRow>,
): Promise<{ readonly flushed: number; readonly remaining: number }> {
  const queue = loadOfflineQueue();
  if (queue.length === 0) {
    return { flushed: 0, remaining: 0 };
  }
  let flushed = 0;
  const remaining: QueuedIssueDraft[] = [];
  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i];
    if (item === undefined) continue;
    try {
      await saveFn(item.entry);
      flushed += 1;
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        remaining.push(...queue.slice(i));
        break;
      }
      remaining.push(item);
    }
  }
  saveOfflineQueue(remaining);
  return { flushed, remaining: remaining.length };
}
