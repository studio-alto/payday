// `vitest/config`'s defineConfig (not plain `vite`'s) so the `test` block below is
// type-checked and merged correctly — same Vite config either way.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon-192.png', 'icon-512.png'],
      workbox: {
        // write-excel-file only backs the "Descargar resumen (Excel)" button —
        // excluded from the offline precache so it doesn't inflate the
        // install/update download for people who never use that one action; it's
        // fetched from the network the one time it's actually needed.
        globIgnores: ['**/exportExcel-*.js'],
        // Push reminders (public/push-sw.js) live in their own file next to the
        // generated service worker.
        importScripts: ['push-sw.js'],
      },
      manifest: {
        name: 'Payday',
        short_name: 'Payday',
        description: 'Tu dinero, cada día — asistente financiero para ingresos variables.',
        theme_color: '#FF5A36',
        background_color: '#F5F5F6',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  test: {
    // jsdom only — component tests render into a fake DOM, not a real browser.
    // Existing lib/*.test.js files are plain functions and run fine here too.
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.js'],
  },
})
