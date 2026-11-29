/**
 * Runs read-change-write steps on the same key one at a time, so two saves arriving together can't
 * each read the old copy and have the second quietly undo the first.
 *
 * This serialises writes within one server process (local `data/` storage, or a single long-running
 * server). Separate serverless instances writing to R2 at the same moment aren't covered.
 */
// Kept on globalThis so every route handler shares one map, even if a bundle loads this module twice.
const holder = globalThis as typeof globalThis & { __keyedLockTails?: Map<string, Promise<unknown>> };
const tails = (holder.__keyedLockTails ??= new Map<string, Promise<unknown>>());

export function withKeyLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(run);
  const tail = result.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return result;
}
