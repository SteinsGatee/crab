import { fileURLToPath, URL } from 'node:url';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [
    tailwindcss(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|zustand)[\\/]/ },
            { name: 'vendor-ui', test: /[\\/]node_modules[\\/](@radix-ui|cmdk|lucide-react|class-variance-authority|clsx|tailwind-merge)[\\/]/ },
            { name: 'vendor-markdown', test: /[\\/]node_modules[\\/](streamdown|@streamdown|katex|remark|rehype|unified|micromark|mdast|hast|remend|highlight\.js)[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.CRAB_API_URL ?? 'http://127.0.0.1:3780',
        changeOrigin: true,
      },
    },
  },
});
