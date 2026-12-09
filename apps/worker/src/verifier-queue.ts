// One independent browser at a time across game verification and film review.
let tail: Promise<unknown> = Promise.resolve();
export function withVerifier<T>(work: () => Promise<T>): Promise<T> {
  const current = tail.then(work);
  tail = current.catch(() => undefined);
  return current;
}
