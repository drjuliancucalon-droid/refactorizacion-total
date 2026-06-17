// ═══════════════════════════════════════════════════════════════
// SISO OcupaSalud — Tests: sanitize.js
// FASE 4 — ETAPA N
// ═══════════════════════════════════════════════════════════════

import { describe, it, expect } from 'vitest';
import { sanitizeInput, escapeHtml, escapeAttr, sanitizeSimple, nl2br, cleanControlChars } from './sanitize.js';

describe('sanitizeInput', () => {
  it('debe escapar caracteres HTML peligrosos', () => {
    expect(sanitizeInput('<script>alert("xss")</script>')).toBe('<script>alert("xss")</script>');
  });

  it('debe manejar null', () => {
    expect(sanitizeInput(null)).toBe(null);
  });

  it('debe manejar undefined', () => {
    expect(sanitizeInput(undefined)).toBe(undefined);
  });

  it('debe manejar números', () => {
    expect(sanitizeInput(123)).toBe(123);
  });
});

describe('escapeHtml', () => {
  it('debe escapar &, <, >', () => {
    expect(escapeHtml('<div class="test">Hello & World</div>')).toBe('<div class="test">Hello & World</div>');
  });

  it('debe manejar null', () => {
    expect(escapeHtml(null)).toBe('');
  });

  it('debe manejar undefined', () => {
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('escapeAttr', () => {
  it('debe escapar &, <, >, comillas', () => {
    expect(escapeAttr('value="test"')).toBe('value="test"');
  });

  it('debe manejar null', () => {
    expect(escapeAttr(null)).toBe('');
  });
});

describe('sanitizeSimple', () => {
  it('debe hacer trim de strings', () => {
    expect(sanitizeSimple('  hello  ')).toBe('hello');
  });

  it('debe manejar null', () => {
    expect(sanitizeSimple(null)).toBe('');
  });

  it('debe manejar números', () => {
    expect(sanitizeSimple(123)).toBe('');
  });
});

describe('nl2br', () => {
  it('debe convertir saltos de línea a <br/>', () => {
    expect(nl2br('line1\nline2')).toBe('line1<br/>line2');
  });

  it('debe manejar null', () => {
    expect(nl2br(null)).toBe('');
  });
});

describe('cleanControlChars', () => {
  it('debe eliminar caracteres de control', () => {
    expect(cleanControlChars('hello\x00world')).toBe('helloworld');
  });

  it('debe manejar null', () => {
    expect(cleanControlChars(null)).toBe(null);
  });
});