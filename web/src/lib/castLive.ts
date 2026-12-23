// Whether a TV is playing something from this app. Kept apart from the casting
// code so the app frame can show its controls without loading that code first.

import { useSyncExternalStore } from "react";

let live = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => live;

export function setCastLive(next: boolean): void {
  if (live === next) return;
  live = next;
  listeners.forEach((listener) => listener());
}

export function useCastLive(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}
