import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The Wavely engine (public/engine.js) is a classic global script loaded at
// runtime, so it is intentionally NOT bundled — it lives in public/ and is
// injected after the React shell mounts. See src/App.jsx.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, open: true },
})
