import { defineConfig } from 'tsup';
export default defineConfig({
  entry: ['src/cli.ts', 'src/mcp.ts', 'src/index.ts'],
  format: ['esm'],
  target: 'node20',
  clean: true,
  dts: { entry: 'src/index.ts' },
  banner: ({ format }) => (format === 'esm' ? { js: '' } : {}),
});
