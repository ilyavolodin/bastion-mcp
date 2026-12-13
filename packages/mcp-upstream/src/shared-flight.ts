/** One piece of work that concurrent callers share. */
export type Flight<T> = { promise: Promise<T>; abort: AbortController; waiters: number };

/**
 * Joins (or starts) the work for `key`. The work gets its own signal, aborted only once every caller has given up,
 * so one caller leaving does not fail the others. The last one to leave sees how the work ended.
 */
export const joinFlight = <T>(
  flights: Map<string, Flight<T>>,
  key: string,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  if (signal.aborted) return Promise.reject(signal.reason);
  let flight = flights.get(key);
  if (flight?.abort.signal.aborted) {
    // Everybody left and it is still winding down: start afresh after it.
    const again = () => joinFlight(flights, key, signal, run);
    return flight.promise.then(again, again);
  }
  if (!flight) {
    const abort = new AbortController();
    const created: Flight<T> = {
      abort,
      waiters: 0,
      promise: run(abort.signal).finally(() => {
        if (flights.get(key) === created) flights.delete(key);
      }),
    };
    flights.set(key, created);
    flight = created;
  }
  const joined = flight;
  joined.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    const leave = () => {
      joined.waiters -= 1;
      if (joined.waiters === 0) joined.abort.abort(signal.reason);
      else reject(signal.reason);
    };
    signal.addEventListener('abort', leave, { once: true });
    joined.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave));
  });
};
