import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // served from https://gabegaglio.github.io/drillco/ on GitHub Pages
  base: '/drillco/',
})
