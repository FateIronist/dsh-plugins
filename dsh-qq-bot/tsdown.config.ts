import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: 'esm',
  fixedExtension: false,
  dts: false,
  external: [
    '@tencent-connect/qqbot-nodejs',
    '@deepseek-ai/cordis',
    '@deepseek-ai/schemastery',
    '@fateironist/dsh-base',
    '@fateironist/dsh-companion-bot/wake',
    '@fateironist/dsh-event-center',
    '@fateironist/dsh-touchpoint',
    '@fateironist/dsh-touchpoint/server',
    '@fate-ironist/touchpoint',
  ],
})
