import { defineConfig } from 'vite';
import aurelia from '@aurelia/vite-plugin';

export default defineConfig({
  plugins: [aurelia({ include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true })],
  build: { target: 'es2022' },
});
