import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  server: {
    host: '0.0.0.0',
    port: 3013,
    watch: {
      // 编辑器/工具做原子保存时会短暂创建 ".xxx.tmpdir/" 与 "*.tmp"；
      // Windows 上 Vite 监听这些临时文件会抛 EBUSY 导致 dev server 直接退出，必须忽略。
      ignored: [/\.tmpdir($|[\\/])/, /\.tmp($|[\\/])/]
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5679',
        changeOrigin: true,
        proxyTimeout: 600000,
        timeout: 600000
      },
      '/static': {
        target: 'http://127.0.0.1:5679',
        changeOrigin: true
      }
    }
  }
})
