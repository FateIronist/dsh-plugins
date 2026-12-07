import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: 'esm',
  fixedExtension: false,
  dts: false,
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/schemastery',
    '@fateironist/dsh-base',
    '@fateironist/dsh-event-center',
    '@fateironist/dsh-touchpoint',
    '@fateironist/dsh-touchpoint/server',
    '@fate-ironist/touchpoint',
    'ws',
  ],
})
