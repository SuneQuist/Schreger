// Web Audio preparation promises do not accept AbortSignal. Stop waiting on
// cancellation and detach the listener on either result. The underlying
// operation may finish later; callers must not allocate resources in it.
export function abortable<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal)
    return operation;

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException('Operation cancelled.', 'AbortError'));
    };

    operation.then(value => {
      cleanup();
      resolve(value);
    }, error => {
      cleanup();
      reject(error);
    });

    if (signal.aborted)
      abort();
    else
      signal.addEventListener('abort', abort, { once: true });
  });
}
