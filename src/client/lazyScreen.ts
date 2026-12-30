import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

type Loaded<T> = { default: T };
type Load<T> = () => Promise<Loaded<T>>;

const arrived = new Map<unknown, unknown>();

/** Fetches a screen before it is wanted. Opening it reports any failure. */
export function warm(load: Load<unknown>): void {
  load().then(
    (module) => arrived.set(load, module),
    () => undefined
  );
}

/**
 * React.lazy, except that a screen already fetched by `warm` is drawn at once.
 * Plain lazy waits on the promise even when its code is here, and React then
 * keeps the loading bars up for 0.3 s: a flash on every first visit.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same bound React.lazy has
export function lazyScreen<T extends ComponentType<any>>(load: Load<T>): LazyExoticComponent<T> {
  return lazy(() => {
    const module = arrived.get(load) as Loaded<T> | undefined;
    // React asks only for `then`, and takes an answer given on the spot.
    return module ? ({ then: (done: (value: Loaded<T>) => void) => done(module) } as unknown as Promise<Loaded<T>>) : load();
  });
}
