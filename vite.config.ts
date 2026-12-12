import preact from '@preact/preset-vite'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [preact()],
  optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
  resolve: { dedupe: ['preact'] },
  worker: { format: 'es' },
  test: { exclude: [...configDefaults.exclude, '**/e2e/**', '**/*.e2e.*'] },
})
