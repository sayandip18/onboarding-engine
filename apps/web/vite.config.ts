import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [react()],
  server: {
    port: 5173,
    // Forward /api/* to the NestJS server so the browser sees one origin.
    proxy: {
      '/api': {
        target: process.env.API_URL ?? 'http://localhost:3000',
        changeOrigin: true,
        xfwd: true, // the API rate limits by client IP
      },
      // Tracked app link: short public URL, served by the API.
      '^/d/': {
        target: process.env.API_URL ?? 'http://localhost:3000',
        changeOrigin: true,
        xfwd: true,
        rewrite: (path) => `/api${path}`,
      },
    },
  },
})
