import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: {
    __SUPABASE_URL__: JSON.stringify('http://127.0.0.1:54321'),
    __SUPABASE_ANON_KEY__: JSON.stringify('test-anon-key'),
    __APP_VERSION__: JSON.stringify('test'),
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    passWithNoTests: true,
    environment: 'node',
  },
});
