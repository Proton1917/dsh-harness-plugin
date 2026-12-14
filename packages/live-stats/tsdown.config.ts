import { defineConfig } from 'tsdown'

const CLIENT_ID = '@proton1917/dsh-live-stats'

export default defineConfig([
  {
    entry: ['src/index.ts'],
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    clean: false,
    dts: false,
  },
  {
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    clean: false,
    dts: false,
    sourcemap: true,
    deps: {
      alwaysBundle: [new RegExp('^@huggingface/tokenizers'), /^@floating-ui\//, /^zod/, new RegExp('^@deepseek-ai/dsh-llm'), /^@deepseek-ai\/dsh-client-store/],
      neverBundle: [
        '@deepseek-ai/cordis',
        'react',
        'react-dom',
        'react/jsx-runtime',
        '@deepseek-ai/dsh-api-session-controller',
        '@deepseek-ai/dsh-api-session-controller/client',
        '@deepseek-ai/dsh-client-ui-conversation',
        '@deepseek-ai/dsh-client-ui-primitives/client',
        '@deepseek-ai/dsh-client-ui-renderer',
        '@deepseek-ai/dsh-client-ui-renderer/client',
      ],
    },
    outputOptions: {
      codeSplitting: false,
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(CLIENT_ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
