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
    alwaysBundle: ['@earendil-works/pi-tui', 'marked', /^@deepseek-ai\/dsh-(?:compaction-basic|llm-pi-ai)\/src\//],
    onlyBundle: ['@earendil-works/pi-tui', '@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-llm-pi-ai',
      'marked', 'marked-cjk-friendly', 'get-east-asian-width'],
  },
  dts: false,
})
