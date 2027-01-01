/**
 * Chromium arguments for the tests: the built extension, and no network. Every
 * answer a test needs is mocked. Without this, a report that is still waiting
 * when its mock goes away would reach the live usage tracker.
 */
export const extensionArgs = (dist: string): string[] => [
  `--disable-extensions-except=${dist}`,
  `--load-extension=${dist}`,
  '--no-proxy-server',
  '--host-resolver-rules=MAP * ~NOTFOUND',
];
