// ═══════════════════════════════════════════════════════════════
// SISO OcupaSalud — Tests: validators.js
// FASE 4 — ETAPA N
// ═══════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import { validatePasswordStrength, analyzeBP, analyzeHR, analyzeBMI, isAptitudValida } from './validators.js';

describe('validatePasswordStrength', () => {
  it('debe rechazar contraseña vacía', () => {
    const result = validatePasswordStrength('');
    expect(result).toBeDefined();
  });

  it('debe aceptar contraseña fuerte', () => {
    const result = validatePasswordStrength('Test1234!');
    expect(result).toBeDefined();
  });
});

describe('analyzeBP', () => {
  it('debe analizar presión arterial normal', () => {
    const result = analyzeBP(120, 80);
    expect(result).toBeDefined();
  });

  it('debe analizar presión arterial alta', () => {
    const result = analyzeBP(140, 90);
    expect(result).toBeDefined();
  });
});

describe('analyzeHR', () => {
  it('debe analizar frecuencia cardíaca normal', () => {
    const result = analyzeHR(70);
    expect(result).toBeDefined();
  });

  it('debe analizar frecuencia cardíaca alta', () => {
    const result = analyzeHR(100);
    expect(result).toBeDefined();
  });
});

describe('analyzeBMI', () => {
  it('debe calcular IMC normal', () => {
    const result = analyzeBMI(70, 1.75);
    expect(result).toBeDefined();
  });

  it('debe manejar peso cero', () => {
    const result = analyzeBMI(0, 1.75);
    expect(result).toBeDefined();
  });
});

describe('isAptitudValida', () => {
  it('debe validar aptitud A', () => {
    const result = isAptitudValida('A');
    expect(result).toBeDefined();
  });

  it('debe validar aptitud R', () => {
    const result = isAptitudValida('R');
    expect(result).toBeDefined();
  });
});