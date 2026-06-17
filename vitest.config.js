// ═══════════════════════════════════════════════════════════════
// SISO OcupaSalud — Configuración de Vitest
// FASE 4 — ETAPA N: Tests Unitarios y de Integración
// ═══════════════════════════════════════════════════════════════

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: [],  // Deshabilitado temporalmente para debug
    include: ['src/**/*.test.{js,jsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/shared/**/*.js', 'src/features/**/*.js'],
      exclude: ['src/test/'],
    },
  },
});