/** Runs before every test file: how long the tests wait for something to appear. */
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react');
  // The 1 second default runs out on a busy machine while a lazy screen is still loading.
  configure({ asyncUtilTimeout: 5_000 });
}

export {};
