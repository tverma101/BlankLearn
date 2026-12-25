/** Runs before every test file. */

// Test files run as threads of one process, where a channel reaches all of them:
// two files with a library open would hear each other's changes.
const own = crypto.randomUUID();
globalThis.BroadcastChannel = class extends BroadcastChannel {
  constructor(name: string) {
    super(`${name} ${own}`);
  }
};

if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react');
  // The 1 second default runs out on a busy machine while a lazy screen is still loading.
  configure({ asyncUtilTimeout: 5_000 });
}

export {};
