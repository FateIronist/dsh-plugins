import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  outDir: 'lib',
  format: 'esm',
  fixedExtension: false,
  dts: false,
  external: [
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-home-paths',
    '@deepseek-ai/schemastery',
  ],
})
