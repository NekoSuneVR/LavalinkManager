import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Use the TypeScript source of workspace packages, so tests need no build first.
  ssr: { resolve: { conditions: ['lm-source', 'node'] } },
  test: {
    include: ['{apps,packages}/*/test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
