import { defineConfig } from 'vite';

// In development the page and the API share an origin through this proxy, as they do behind Nginx.
const target = process.env.LUMINA_API_PROXY || 'http://127.0.0.1:8000';
const proxy = { '/seats': target, '/bookings': target };

export default defineConfig({
  base: './',
  server: { proxy },
  preview: { proxy },
  build: { chunkSizeWarningLimit: 800 },
});
