import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  clean: false,
  deps: {
    alwaysBundle: ['@earendil-works/pi-tui', 'marked', /^@deepseek-ai\/dsh-compaction-basic\/src\//],
    onlyBundle: ['@earendil-works/pi-tui', '@deepseek-ai/dsh-compaction-basic', 'marked', 'marked-cjk-friendly', 'get-east-asian-width'],
  },
  dts: false,
})
