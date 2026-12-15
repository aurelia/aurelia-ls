/** Exercise the real provider with independent subscriptions, including the cold F2 bridge. */
export function renameInputEvents<Document, Uri>() {
  function signal<T>() {
    const listeners = new Set<(value: T) => void>();
    return {
      subscribe(listener: (value: T) => void) {
        listeners.add(listener);
        return { dispose() { listeners.delete(listener); } };
      },
      fire(value: T) { for (const listener of [...listeners]) listener(value); },
      get size() { return listeners.size; },
    };
  }
  const opened = signal<Document>();
  const closed = signal<Document>();
  const edited = signal<{ document: Document }>();
  const sessions = signal<void>();
  const created = signal<Uri>();
  const changed = signal<Uri>();
  const deleted = signal<Uri>();
  const cancelled = signal<void>();
  return {
    opened, closed, edited, sessions, created, changed, deleted,
    workspace: {
      onDidOpenTextDocument: opened.subscribe,
      onDidCloseTextDocument: closed.subscribe,
      onDidChangeTextDocument: edited.subscribe,
    },
    fileEvents: [{ onDidCreate: created.subscribe, onDidChange: changed.subscribe, onDidDelete: deleted.subscribe }],
    token: {
      isCancellationRequested: false,
      onCancellationRequested: cancelled.subscribe,
      cancel() { this.isCancellationRequested = true; cancelled.fire(); },
    },
    get listening() {
      return opened.size + closed.size + edited.size + sessions.size
        + created.size + changed.size + deleted.size + cancelled.size;
    },
  };
}
