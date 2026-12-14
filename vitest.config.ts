import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/** Per-file gate (testing.md §2). Globs do not inherit `perFile`, so each one sets it. */
const gate = (percent: number) => ({ perFile: true, lines: percent, branches: percent });

export default defineConfig({
  plugins: [react()],
  test: {
    restoreMocks: true,
    unstubGlobals: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: [
            'src/main/**/*.test.ts',
            'src/preload/**/*.test.ts',
            'src/shared/**/*.test.ts',
            'test/**/*.test.ts',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'renderer',
          environment: 'jsdom',
          include: ['src/renderer/**/*.test.{ts,tsx}'],
          setupFiles: ['test/support/jsdom-setup.ts'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        // Entry glue (phase-1-plan §2.7): wires Electron/React together and is covered by E2E.
        'src/main/index.ts',
        'src/preload/index.ts',
        'src/renderer/main.tsx',
        // Type-only modules: they compile to nothing, so there is no code to cover.
        'src/**/*.d.ts',
        'src/main/services/storage/types.ts',
        'src/main/services/secrets/types.ts',
        'src/main/services/telemetry/types.ts',
      ],
      reporter: ['text-summary', 'text', 'html'],
      thresholds: {
        'src/main/**': gate(80),
        'src/shared/**': gate(80),
        // Everything in the renderer (App, hooks, themes…) at 60%, with stores held to 80%.
        'src/renderer/**': gate(60),
        'src/renderer/stores/**': gate(80),
      },
    },
  },
});
