import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte({ hot: !process.env.VITEST })],
  resolve: {
    alias: {
      // SvelteKit's $lib alias, so modules that import "$lib/..." are testable
      // (vitest doesn't load the SvelteKit plugin that normally provides it).
      $lib: fileURLToPath(new URL('./src/lib', import.meta.url)),
    },
    // Resolve svelte to its client build (mount() etc.) — without this the
    // node-default resolution picks the server build and mounted component
    // tests fail with lifecycle_function_unavailable.
    conditions: ['browser'],
  },
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.{js,ts}'],
    setupFiles: ['./src/vitest.setup.ts'],
    // Vitest starts one worker per core. On a 20-core laptop slowed down by its
    // power state, 19 of them starved each other past the 5 s test timeout; 12
    // did not. A cap, not a longer timeout: a hung test still fails as fast.
    // Machines with 13 cores or fewer (CI runners too) keep vitest's default.
    ...(availableParallelism() > 13 ? { maxWorkers: 12 } : {}),
  },
});
