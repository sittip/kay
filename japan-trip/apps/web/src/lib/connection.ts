import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

/**
 * Online means the server answers, not just that Wi-Fi is on. Drives TanStack Query too: reads pause
 * while offline and are repeated when the connection returns. Writes are refused, never queued.
 */
let online = navigator.onLine;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === online) return;
  online = next;
  onlineManager.setOnline(next);
  listeners.forEach((l) => l());
}
async function probe() {
  clearTimeout(timer);
  try {
    const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (res.status < 500) return set(true);
  } catch {
    // still unreachable
  }
  timer = setTimeout(probe, 5000);
}
export function reportUnreachable() {
  set(false);
  clearTimeout(timer);
  timer = setTimeout(probe, 3000);
}
export const checkConnection = probe;
export const isOnline = () => online;

onlineManager.setEventListener(() => () => undefined);
onlineManager.setOnline(online);
if (!online) timer = setTimeout(probe, 3000);
window.addEventListener('offline', reportUnreachable);
window.addEventListener('online', () => void probe());

export const useOnline = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), isOnline);
