import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', server: 'src/server.ts' },
  outDir: 'lib',
  format: 'esm',
  fixedExtension: false,
  dts: false,
  external: [
    '@fate-ironist/touchpoint',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/schemastery',
    '@fateironist/dsh-base',
    '@fateironist/dsh-companion-bot',
    '@fateironist/dsh-companion-bot/wake',
    '@fateironist/dsh-event-center',
  ],
})
