import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({
  plugins: [vue()],
  optimizeDeps: {
    include: [
      'sql.js',
      'sql-formatter',
      'node-sql-parser/build/mysql.js',
      'node-sql-parser/build/postgresql.js',
    ],
  },
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**', '**/.tools/**'] } },
  build: { target: 'safari16', chunkSizeWarningLimit: 950 },
  worker: { format: 'es' },
})
