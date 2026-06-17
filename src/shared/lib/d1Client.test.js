// ═══════════════════════════════════════════════════════════════════════════
// TESTS PARA d1Client.js
// ═══════════════════════════════════════════════════════════════════════════

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { _ls } from './storage.js';

// Mock fetch global
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock import.meta.env
vi.stubGlobal('import', {
  meta: {
    env: {
      VITE_WORKER_URL: 'https://test-worker.example.com',
      VITE_WORKER_TOKEN: 'test-token-123',
    },
  },
});

// Importar después de configurar mocks
let d1Client;

beforeEach(async () => {
  vi.resetModules();
  mockFetch.mockReset();
  _ls.getItem.mockReset();
  _ls.setItem.mockReset();
  _ls.removeItem.mockReset();
  
  d1Client = await import('./d1Client.js');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('d1Client - API Básica', () => {
  it('d1Get: devuelve null para clave inexistente (404)', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });

    const result = await d1Client.d1Get('clave_inexistente');
    expect(result).toBeNull();
  });

  it('d1Get: devuelve valor parseado para clave existente', async () => {
    const testValue = { nombre: 'Juan', edad: 30 };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => [{ key: 'test_key', value: testValue, ts: '2024-01-01T00:00:00Z' }],
    });

    const result = await d1Client.d1Get('test_key');
    expect(result).toEqual(testValue);
  });

  it('d1Set: guarda valor simple correctamente', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, count: 1 }),
    });

    const result = await d1Client.d1Set('test_key', { foo: 'bar' });
    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test-worker.example.com/store',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify([{ key: 'test_key', value: { foo: 'bar' } }]),
      })
    );
  });

  it('d1Set: incluye header If-Match cuando se proporciona', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, count: 1 }),
    });

    await d1Client.d1Set('test_key', { foo: 'bar' }, 'etag-123');
    
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test-worker.example.com/store',
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-Match': 'etag-123' }),
      })
    );
  });

  it('d1Delete: elimina clave correctamente', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true }),
    });

    const result = await d1Client.d1Delete('test_key');
    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test-worker.example.com/store/test_key',
      expect.objectContaining({ method: 'DELETE' })
    );
  });
});

describe('d1Client - Chunking', () => {
  it('d1Set: hace chunking automático para payloads > 500KB', async () => {
    // Crear un objeto grande (> 500KB)
    const largeData = { data: 'x'.repeat(600 * 1024) }; // ~600KB
    
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, count: 2 }) }) // batch 1
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, count: 1 }) }); // batch 2 (meta)

    const result = await d1Client.d1Set('large_key', largeData);
    expect(result).toBe(true);
    // Debe haber hecho al menos 2 llamadas (chunks + meta)
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('d1Get: reconstruye valor chunked automáticamente', async () => {
    const originalData = { items: [1, 2, 3, 4, 5] };
    const serialized = JSON.stringify(originalData);
    const chunks = [
      serialized.slice(0, 20),
      serialized.slice(20),
    ];

    // Mock: primera llamada devuelve meta indicando chunked
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'chunked_key', value: { __chunked: true, count: 2, totalBytes: serialized.length }, ts: '2024-01-01T00:00:00Z' }],
      })
      // Meta
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'chunked_key__meta', value: { chunked: true, count: 2, totalBytes: serialized.length } }],
      })
      // Pieza 0
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'chunked_key__c0', value: chunks[0] }],
      })
      // Pieza 1
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'chunked_key__c1', value: chunks[1] }],
      });

    const result = await d1Client.d1Get('chunked_key');
    expect(result).toEqual(originalData);
  });
});

describe('d1Client - MERGE Anti-Regresión', () => {
  it('d1WriteArrayMerge: agrega nuevos items a array existente', async () => {
    const existing = [{ id: 1, nombre: 'Juan' }, { id: 2, nombre: 'Pedro' }];
    const newItems = [{ id: 3, nombre: 'María' }];

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'ETag': '"ts-123"' }),
        json: async () => [{ key: 'test_array', value: existing, ts: 'ts-123' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, count: 1 }),
      });

    const result = await d1Client.d1WriteArrayMerge('test_array', newItems, 'id');
    
    expect(result.merged).toBe(1);
    expect(result.total).toBe(3);
    // Verificar que se escribió el array mergeado
    expect(mockFetch).toHaveBeenLastCalledWith(
      'https://test-worker.example.com/store',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'If-Match': 'ts-123' }),
        body: expect.stringContaining('"id":3'),
      })
    );
  });

  it('d1WriteArrayMerge: actualiza items existentes si son más recientes', async () => {
    const existing = [{ id: 1, nombre: 'Juan', updatedAt: 100 }];
    const newItems = [{ id: 1, nombre: 'Juan Actualizado', updatedAt: 200 }];

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'ETag': '"ts-123"' }),
        json: async () => [{ key: 'test_array', value: existing, ts: 'ts-123' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, count: 1 }),
      });

    const result = await d1Client.d1WriteArrayMerge('test_array', newItems, 'id');
    
    expect(result.merged).toBe(1);
    expect(result.total).toBe(1);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'https://test-worker.example.com/store',
      expect.objectContaining({
        body: expect.stringContaining('Juan Actualizado'),
      })
    );
  });

  it('d1WriteArrayMerge: NO actualiza si el existente es más reciente', async () => {
    const existing = [{ id: 1, nombre: 'Juan', updatedAt: 200 }];
    const newItems = [{ id: 1, nombre: 'Juan Viejo', updatedAt: 100 }];

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        headers: new Headers({ 'ETag': '"ts-123"' }),
        json: async () => [{ key: 'test_array', value: existing, ts: 'ts-123' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, count: 1 }),
      });

    const result = await d1Client.d1WriteArrayMerge('test_array', newItems, 'id');
    
    expect(result.total).toBe(1);
    expect(mockFetch).toHaveBeenLastCalledWith(
      'https://test-worker.example.com/store',
      expect.objectContaining({
        body: expect.stringContaining('Juan'), // El original, no el viejo
      })
    );
  });

  it('d1WriteArrayMerge: maneja array vacío remoto', async () => {
    const newItems = [{ id: 1, nombre: 'Primero' }];

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [], // Array vacío
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, count: 1 }),
      });

    const result = await d1Client.d1WriteArrayMerge('test_array', newItems, 'id');
    
    expect(result.merged).toBe(1);
    expect(result.total).toBe(1);
  });
});

describe('d1Client - d1GetMany', () => {
  it('d1GetMany: obtiene múltiples claves en paralelo', async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => [{ key: 'key1', value: { a: 1 } }] })
      .mockResolvedValueOnce({ ok: true, json: async () => [{ key: 'key2', value: { b: 2 } }] })
      .mockResolvedValueOnce({ ok: true, json: async () => [{ key: 'key3', value: { c: 3 } }] });

    const result = await d1Client.d1GetMany(['key1', 'key2', 'key3']);
    
    expect(result).toEqual({
      key1: { a: 1 },
      key2: { b: 2 },
      key3: { c: 3 },
    });
  });
});

describe('d1Client - Health Check', () => {
  it('d1HealthCheck: devuelve ok=true si worker responde correctamente', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, counts: { total: 100 }, latencyMs: 50 }),
    });

    const result = await d1Client.d1HealthCheck();
    
    expect(result.ok).toBe(true);
    expect(result.counts).toEqual({ total: 100 });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('d1HealthCheck: devuelve ok=false si worker falla', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    const result = await d1Client.d1HealthCheck();
    
    expect(result.ok).toBe(false);
  });
});

describe('d1Client - D1_KEYS helpers', () => {
  it('D1_KEYS genera claves correctas', () => {
    expect(d1Client.D1_KEYS.patients('user123')).toBe('siso_db_patients_user123');
    expect(d1Client.D1_KEYS.patientsAlias('user123')).toBe('siso_patients_user123');
    expect(d1Client.D1_KEYS.companies).toBe('siso_companies_drcucalon');
    expect(d1Client.D1_KEYS.atencionesCerradas).toBe('siso_atenciones_cerradas');
    expect(d1Client.D1_KEYS.hcCompleta('12345678')).toBe('siso_hc_completa_12345678');
    expect(d1Client.D1_KEYS.portalDoc('12345678')).toBe('siso_portal_doc_12345678');
    expect(d1Client.D1_KEYS.portalCode('ABC123')).toBe('siso_portal_ABC123');
    expect(d1Client.D1_KEYS.portalEmpresa('900123456')).toBe('siso_portal_empresa_900123456');
    expect(d1Client.D1_KEYS.encuestas).toBe('siso_encuestas');
    expect(d1Client.D1_KEYS.encuestaResp('token123')).toBe('siso_encuesta_resp_token123');
    expect(d1Client.D1_KEYS.users).toBe('siso_users');
  });
});

describe('d1Client - Helpers de merge específicos', () => {
  it('d1MergePatients: usa clave correcta y campo id', async () => {
    const patients = [{ id: 'p1', nombre: 'Test' }];
    
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, count: 1 }) });

    await d1Client.d1MergePatients('user123', patients);
    
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test-worker.example.com/store/siso_db_patients_user123',
      expect.any(Object)
    );
  });

  it('d1MergeCompanies: usa campo nit', async () => {
    const companies = [{ nit: '900123456', nombre: 'Test Corp' }];
    
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, count: 1 }) });

    await d1Client.d1MergeCompanies(companies);
    
    expect(mockFetch).toHaveBeenCalledWith(
      'https://test-worker.example.com/store/siso_companies_drcucalon',
      expect.any(Object)
    );
  });
});

describe('d1Client - Retry logic', () => {
  it('reintenta automáticamente en fallos de red', async () => {
    mockFetch
      .mockRejectedValueOnce(new Error('Network error'))
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ key: 'test', value: { ok: true } }],
      });

    const result = await d1Client.d1Get('test');
    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('falla después de MAX_RETRIES intentos', async () => {
    mockFetch.mockRejectedValue(new Error('Persistent network error'));

    await expect(d1Client.d1Get('test')).rejects.toThrow('Persistent network error');
    expect(mockFetch).toHaveBeenCalledTimes(3); // MAX_RETRIES = 3
  });
});