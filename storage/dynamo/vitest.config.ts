import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/*.ts'],
    testTimeout: 15000,
    coverage: {
      reporter: ['json', 'lcov', 'text'],
      reportOnFailure: true,
      exclude: ['src/types.ts', 'dist', 'vitest.config.ts'],
    },
  },
});
