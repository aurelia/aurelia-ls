import aurelia from '@aurelia/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [aurelia({ hmr: false })],
  server: { port: 41731 },
  esbuild: { target: 'es2022' },
  build: { target: 'es2022' },
});
