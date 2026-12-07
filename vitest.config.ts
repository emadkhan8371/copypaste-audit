import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'census/**/*.test.ts', 'site/**/*.test.ts'], testTimeout: 20000 } });
