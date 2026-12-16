type ResetListener = () => void;

const listeners = new Set<ResetListener>();

export function subscribeAppReset(listener: ResetListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitAppReset(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}
