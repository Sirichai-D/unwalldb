import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import path from 'path';
import fs from 'fs';
import { builtinModules } from 'module';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      // Dev only: the react-refresh preamble is an inline script, which the app's CSP refuses
      name: 'dev-csp',
      apply: 'serve',
      transformIndexHtml: (html: string) =>
        html.replace("script-src 'self';", "script-src 'self' 'unsafe-inline';"),
    },
    {
      name: 'flatten-html',
      closeBundle() {
        const src = path.resolve(__dirname, 'dist/renderer/src/renderer/index.html');
        const dest = path.resolve(__dirname, 'dist/renderer/index.html');
        if (fs.existsSync(src)) {
          let html = fs.readFileSync(src, 'utf-8');
          // Ensure asset links are relative to dist/renderer/
          html = html.replace(/\.\.\/\.\.\/assets\//g, './assets/');
          fs.writeFileSync(dest, html, 'utf-8');
        }
      },
    },
    electron([
      {
        // Electron Main Process Entry
        entry: 'src/main/index.ts',
        vite: {
          resolve: {
            alias: {
              '@shared': path.resolve(__dirname, './src/shared'),
            },
          },
          build: {
            outDir: 'dist/main',
            sourcemap: true,
            minify: false,
            rollupOptions: {
              external: [
                'electron',
                'node:sqlite',
                'mysql2',
                'mysql2/promise',
                /^mysql2(\/.*)?$/,
                'pg',
                /^pg(\/.*)?$/,
                'mongodb',
                /^mongodb(\/.*)?$/,
                'ssh2',
                /^ssh2(\/.*)?$/,
                ...builtinModules,
                ...builtinModules.map((m) => `node:${m}`),
              ],
              output: {
                entryFileNames: '[name].js',
              },
            },
          },
        },
      },
      {
        // Electron Preload Script Entry
        entry: 'src/preload/index.ts',
        onstart(options) {
          // Notify renderer to reload when preload changes
          options.reload();
        },
        vite: {
          plugins: [
            {
              name: 'ensure-preload-cjs',
              closeBundle() {
                const preloadDir = path.resolve(__dirname, 'dist/preload');
                const jsPath = path.join(preloadDir, 'index.js');
                const cjsPath = path.join(preloadDir, 'index.cjs');
                if (fs.existsSync(jsPath)) {
                  let code = fs.readFileSync(jsPath, 'utf-8');
                  code = code.replace(
                    /import\s*\{([^}]+)\}\s*from\s*["']electron["'];?/g,
                    (_m, imports) => `const {${imports}} = require("electron");`
                  );
                  code = code.replace(/^\s*export\s*\{\s*\};?\s*$/gm, '');
                  fs.writeFileSync(cjsPath, code, 'utf-8');
                  fs.writeFileSync(jsPath, code, 'utf-8');
                }
              },
            },
          ],
          resolve: {
            alias: {
              '@shared': path.resolve(__dirname, './src/shared'),
            },
          },
          build: {
            outDir: 'dist/preload',
            sourcemap: true,
            minify: false,
            rollupOptions: {
              external: [
                'electron',
                ...builtinModules,
                ...builtinModules.map((m) => `node:${m}`),
              ],
              output: {
                format: 'cjs',
                entryFileNames: '[name].js',
              },
            },
          },
        },
      },
    ]),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src/renderer'),
      '@shared': path.resolve(__dirname, './src/shared'),
    },
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/renderer/index.html'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
