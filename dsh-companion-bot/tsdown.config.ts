import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts', wake: 'src/subscription/wake.ts' },
  outDir: 'lib',
  format: 'esm',
  fixedExtension: false,
  dts: false,
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-agent',
    '@deepseek-ai/dsh-sandbox',
    '@deepseek-ai/dsh-sandbox-policy',
    '@deepseek-ai/dsh-session',
    '@deepseek-ai/dsh-system-prompt',
    '@deepseek-ai/dsh-tools',
    '@deepseek-ai/dsh-user-approval',
    '@deepseek-ai/schemastery',
    '@fateironist/dsh-base',
    '@fateironist/dsh-event-center',
  ],
})
