import type { CancellationToken, Disposable } from "vscode";

export const INITIAL_CONTEXT_READINESS_TIMEOUT_MS = 15_000;

/** Revoke the local wait even if the server doesn't acknowledge cancellation.
 * Never abandon the editor's non-cancellable language switch this way. */
export async function untilContextCancellation<T>(
  operation: Promise<T>,
  token: CancellationToken,
): Promise<T> {
  let subscription: Disposable | undefined;
  const cancellation = new Promise<never>((_resolve, reject) => {
    const cancel = () => reject(Object.assign(new Error("Context request superseded."), { name: "Canceled" }));
    if (token.isCancellationRequested) cancel();
    else subscription = token.onCancellationRequested(cancel);
  });
  try {
    return await Promise.race([cancellation, operation]);
  } finally {
    subscription?.dispose();
  }
}

export async function settlesBeforeDeadline(operation: Promise<unknown>, milliseconds: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timeout = setTimeout(() => resolve(false), milliseconds);
  });
  try {
    return await Promise.race([
      operation.then(() => true, () => true),
      deadline,
    ]);
  } finally {
    if (timeout != null) clearTimeout(timeout);
  }
}
