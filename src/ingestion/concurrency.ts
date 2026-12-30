/** Run tasks one at a time per key, within this process. */
export function keyedLock() {
  const tails = new Map<string, Promise<unknown>>();
  return function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (tails.get(key) ?? Promise.resolve()).then(task, task);
    const tail = run.catch(() => {});
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

/** Work through items with `width` workers, starting nothing new once `keepGoing` says no. */
export async function runPool<T, R>(
  items: T[],
  width: number,
  keepGoing: () => boolean,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const queue = [...items];
  const results: R[] = [];
  async function worker() {
    while (queue.length > 0 && keepGoing()) results.push(await task(queue.shift()!));
  }
  await Promise.all(Array.from({ length: width }, worker));
  return results;
}
