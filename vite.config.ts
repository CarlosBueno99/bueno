import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { TanStackRouterVite } from '@tanstack/router-vite-plugin'
import path from 'path'

export default defineConfig({
  plugins: [TanStackRouterVite(), react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
        xfwd: true,
        timeout: 150000,
        proxyTimeout: 150000,
      },
    },
  },
  build: {
    outDir: 'dist/static',
    rolldownOptions: {
      output: {
        // Framework code changes far less often than the app; separate chunks
        // stay cached across deploys. Only eagerly loaded packages are listed,
        // so lazy ones (PostHog, Leaflet) remain behind their dynamic imports.
        codeSplitting: {
          groups: [
            { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'clerk', test: /[\\/]node_modules[\\/]@clerk[\\/]/ },
            { name: 'tanstack', test: /[\\/]node_modules[\\/]@tanstack[\\/]/ },
          ],
        },
      },
    },
  },
})
