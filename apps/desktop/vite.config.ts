import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));

/** CSP estrita apenas no build de produção (o dev server do Vite exige scripts inline e websocket). */
function productionCsp(): Plugin {
  return {
    name: 'bonsai-agent-studio-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const csp = [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; ');
      return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`);
    },
  };
}

export default defineConfig({
  root: path.join(root, 'src/renderer'),
  base: './',
  plugins: [react(), productionCsp()],
  server: { port: 5173, strictPort: false, host: '127.0.0.1' },
  build: {
    outDir: path.join(root, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome140',
    sourcemap: true,
    // O lightningcss (minificador padrão) rejeita `select::picker(select) option`, usado nos estilos do select nativo.
    cssMinify: 'esbuild',
    // Carregado do disco local pelo Electron; um único chunk é aceitável.
    chunkSizeWarningLimit: 1500,
  },
});
