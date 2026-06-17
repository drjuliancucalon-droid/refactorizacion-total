// ═══════════════════════════════════════════════════════════════════════════
// D1 CLIENT — Cliente para Worker D1 (Cloudflare)
// Sustituye Supabase siso_store como almacenamiento en nube
// ═══════════════════════════════════════════════════════════════════════════

import { _ls } from './storage.js';

// Configuración desde variables de entorno (Vite las inyecta en build time)
const WORKER_URL = import.meta.env.VITE_WORKER_URL || 'https://siso-api.dr-juliancucalon.workers.dev';
const WORKER_TOKEN = import.meta.env.VITE_WORKER_TOKEN || '';

// Umbral de chunking: 500KB (igual que el Worker)
const CHUNK_SIZE = 500 * 1024;
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 500;

// ─────────────────────────────────────────────────────────────────────────────
// Utilidades internas
// ─────────────────────────────────────────────────────────────────────────────

function getHeaders(extra = {}) {
  return {
    'Content-Type': 'application/json',
    'X-Siso-Token': WORKER_TOKEN,
    ...extra,
  };
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options, attempt = 1) {
  try {
    const response = await fetch(url, options);
    return response;
  } catch (err) {
    if (attempt >= MAX_RETRIES) throw err;
    const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt - 1) + Math.random() * 100;
    await sleep(backoff);
    return fetchWithRetry(url, options, attempt + 1);
  }
}

function chunkString(str, size = CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < str.length; i += size) {
    chunks.push(str.slice(i, i + size));
  }
  return chunks;
}

function joinChunks(chunks) {
  return chunks.join('');
}

// ─────────────────────────────────────────────────────────────────────────────
// API BÁSICA
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Obtiene un valor por clave. Maneja auto-deschunking si la clave está fragmentada.
 * @param {string} key - Clave a leer
 * @returns {Promise<any|null>} Valor parseado o null si no existe
 */
export async function d1Get(key) {
  try {
    // Primero intentamos leer la clave directa
    const response = await fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: getHeaders(),
    });

    if (!response.ok) {
      if (response.status === 404) return null;
      throw new Error(`d1Get ${key}: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    // El Worker devuelve array [{ key, value, ts }]
    if (!Array.isArray(data) || data.length === 0) return null;

    const row = data[0];
    let value = row.value;

    // Si hay meta de chunking, reconstruir
    if (value && typeof value === 'object' && value.__chunked) {
      return await _reconstructChunked(key);
    }

    return value;
  } catch (err) {
    console.error(`[d1Client] d1Get error for ${key}:`, err);
    throw err;
  }
}

/**
 * Guarda un valor por clave. Auto-chunking si supera 500KB.
 * @param {string} key - Clave
 * @param {any} value - Valor a guardar (se serializa a JSON)
 * @param {string} [ifMatch] - ETag para locking optimista (opcional)
 * @returns {Promise<boolean>} true si OK
 */
export async function d1Set(key, value, ifMatch = null) {
  try {
    const serialized = JSON.stringify(value);
    const bytes = new TextEncoder().encode(serialized).length;

    // Si supera el umbral, hacer chunking
    if (bytes > CHUNK_SIZE) {
      return await _setChunked(key, serialized, ifMatch);
    }

    // Escritura simple
    const headers = getHeaders();
    if (ifMatch) headers['If-Match'] = ifMatch;

    const response = await fetchWithRetry(`${WORKER_URL}/store`, {
      method: 'POST',
      headers,
      body: JSON.stringify([{ key, value }]),
    });

    if (!response.ok) {
      if (response.status === 409) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(`ETAG_MISMATCH: ${errData.currentTs || 'conflict'}`);
      }
      throw new Error(`d1Set ${key}: ${response.status} ${response.statusText}`);
    }

    return true;
  } catch (err) {
    console.error(`[d1Client] d1Set error for ${key}:`, err);
    throw err;
  }
}

/**
 * Obtiene múltiples claves en una sola petición (batch GET via prefix o individual)
 * @param {string[]} keys - Array de claves
 * @returns {Promise<Object>} Objeto { key: value }
 */
export async function d1GetMany(keys) {
  if (!keys.length) return {};

  try {
    // Si son pocas claves, hacer peticiones paralelas
    if (keys.length <= 10) {
      const results = await Promise.all(keys.map(k => d1Get(k).then(v => [k, v])));
      return Object.fromEntries(results);
    }

    // Para muchas claves, usar prefix si comparten prefijo común
    const commonPrefix = _findCommonPrefix(keys);
    if (commonPrefix && commonPrefix.length > 3) {
      const response = await fetchWithRetry(`${WORKER_URL}/store/prefix/${encodeURIComponent(commonPrefix)}`, {
        method: 'GET',
        headers: getHeaders(),
      });

      if (response.ok) {
        const data = await response.json();
        const result = {};
        for (const row of data) {
          if (keys.includes(row.key)) {
            result[row.key] = row.value;
          }
        }
        // Completar las que falten con peticiones individuales
        const missing = keys.filter(k => !(k in result));
        if (missing.length) {
          const more = await Promise.all(missing.map(k => d1Get(k).then(v => [k, v])));
          Object.assign(result, Object.fromEntries(more));
        }
        return result;
      }
    }

    // Fallback: peticiones paralelas en batches
    const result = {};
    const BATCH = 20;
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      const batchResults = await Promise.all(batch.map(k => d1Get(k).then(v => [k, v])));
      Object.assign(result, Object.fromEntries(batchResults));
    }
    return result;
  } catch (err) {
    console.error('[d1Client] d1GetMany error:', err);
    throw err;
  }
}

/**
 * Elimina una clave
 * @param {string} key - Clave a eliminar
 * @returns {Promise<boolean>} true si OK
 */
export async function d1Delete(key) {
  try {
    const response = await fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(key)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });

    return response.ok;
  } catch (err) {
    console.error(`[d1Client] d1Delete error for ${key}:`, err);
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MERGE ANTI-REGRESIÓN PARA ARRAYS (CRÍTICO)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Escribe un array haciendo MERGE por idField (nunca sobreescribe).
 * Lee el valor remoto, hace merge local, y escribe con If-Match para evitar race conditions.
 * 
 * @param {string} key - Clave D1 (ej: 'siso_atenciones_cerradas')
 * @param {Array} newItems - Nuevos items a agregar/actualizar
 * @param {string} [idField='id'] - Campo identificador único
 * @returns {Promise<{merged: number, total: number}>} Resultado del merge
 */
export async function d1WriteArrayMerge(key, newItems, idField = 'id') {
  if (!Array.isArray(newItems) || newItems.length === 0) {
    return { merged: 0, total: 0 };
  }

  // 1. Leer valor actual remoto (con ETag para locking optimista)
  let currentArray = [];
  let etag = null;

  try {
    const response = await fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: getHeaders(),
    });

    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        currentArray = data[0].value || [];
        etag = response.headers.get('ETag')?.replace(/"/g, '') || null;
      }
    }
  } catch (err) {
    console.warn(`[d1Client] d1WriteArrayMerge: error leyendo ${key}, asumiendo array vacío:`, err);
  }

  // 2. Hacer MERGE local por idField
  const existingMap = new Map();
  for (const item of currentArray) {
    if (item && item[idField]) {
      existingMap.set(item[idField], item);
    }
  }

  let mergedCount = 0;
  for (const newItem of newItems) {
    const id = newItem[idField];
    if (!id) continue;

    const existing = existingMap.get(id);
    if (!existing) {
      // Nuevo item
      existingMap.set(id, newItem);
      mergedCount++;
    } else {
      // Actualizar solo si el nuevo es más reciente o tiene más datos
      const existingUpdated = existing.updatedAt || existing.fecha || 0;
      const newUpdated = newItem.updatedAt || newItem.fecha || 0;
      if (newUpdated >= existingUpdated) {
        existingMap.set(id, { ...existing, ...newItem });
        mergedCount++;
      }
    }
  }

  const mergedArray = Array.from(existingMap.values());

  // 3. Escribir con If-Match para evitar race conditions
  if (etag) {
    await d1Set(key, mergedArray, etag);
  } else {
    await d1Set(key, mergedArray);
  }

  return { merged: mergedCount, total: mergedArray.length };
}

/**
 * Versión que lee localStorage primero, luego D1, y hace merge bidireccional
 * Útil para operaciones offline-first
 */
export async function d1WriteArrayMergeWithLocal(key, newItems, idField = 'id', localKey = null) {
  const lsKey = localKey || key;
  
  // 1. Leer de localStorage
  const localData = _ls.getItem(lsKey);
  let localArray = [];
  try { localArray = localData ? JSON.parse(localData) : []; } catch { localArray = []; }

  // 2. Leer de D1
  let remoteArray = [];
  let etag = null;
  try {
    const response = await fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: getHeaders(),
    });
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        remoteArray = data[0].value || [];
        etag = response.headers.get('ETag')?.replace(/"/g, '') || null;
      }
    }
  } catch (err) {
    console.warn(`[d1Client] d1WriteArrayMergeWithLocal: error leyendo D1 ${key}:`, err);
  }

  // 3. Merge tripartito: local ∪ remote ∪ newItems
  const mergedMap = new Map();
  
  for (const item of [...localArray, ...remoteArray]) {
    if (item && item[idField]) {
      mergedMap.set(item[idField], item);
    }
  }

  for (const newItem of newItems) {
    const id = newItem[idField];
    if (!id) continue;
    const existing = mergedMap.get(id);
    if (!existing) {
      mergedMap.set(id, newItem);
    } else {
      const existingUpdated = existing.updatedAt || existing.fecha || 0;
      const newUpdated = newItem.updatedAt || newItem.fecha || 0;
      if (newUpdated >= existingUpdated) {
        mergedMap.set(id, { ...existing, ...newItem });
      }
    }
  }

  const finalArray = Array.from(mergedMap.values());

  // 4. Escribir a D1 con If-Match
  if (etag) {
    await d1Set(key, finalArray, etag);
  } else {
    await d1Set(key, finalArray);
  }

  // 5. Actualizar localStorage
  _ls.setItem(lsKey, JSON.stringify(finalArray));

  return { merged: newItems.length, total: finalArray.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// CHUNKING INTERNO
// ─────────────────────────────────────────────────────────────────────────────

async function _setChunked(key, serialized, ifMatch = null) {
  const chunks = chunkString(serialized);
  const pieceCount = chunks.length;
  const meta = {
    chunked: true,
    count: pieceCount,
    totalBytes: serialized.length,
    ts: Date.now(),
  };

  // Preparar todas las escrituras: piezas + meta
  const rows = [];
  for (let i = 0; i < pieceCount; i++) {
    rows.push({ key: `${key}__c${i}`, value: chunks[i] });
  }
  rows.push({ key: `${key}__meta`, value: meta });

  // Escribir en batches de 50 (límite D1 binds)
  const headers = getHeaders();
  if (ifMatch) headers['If-Match'] = ifMatch;

  for (let i = 0; i < rows.length; i += 50) {
    const batch = rows.slice(i, i + 50);
    const response = await fetchWithRetry(`${WORKER_URL}/store`, {
      method: 'POST',
      headers,
      body: JSON.stringify(batch),
    });

    if (!response.ok) {
      if (response.status === 409) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(`ETAG_MISMATCH en chunk ${i}: ${errData.currentTs || 'conflict'}`);
      }
      throw new Error(`d1Set chunked ${key}: ${response.status} ${response.statusText}`);
    }
  }

  return true;
}

async function _reconstructChunked(baseKey) {
  // Leer meta
  const metaResponse = await fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(baseKey + '__meta')}`, {
    method: 'GET',
    headers: getHeaders(),
  });

  if (!metaResponse.ok) throw new Error(`Meta no encontrada para ${baseKey}`);
  const metaData = await metaResponse.json();
  if (!Array.isArray(metaData) || !metaData.length) throw new Error(`Meta vacía para ${baseKey}`);
  
  const meta = metaData[0].value;
  if (!meta?.chunked || !Number.isFinite(meta.count)) {
    throw new Error(`Meta inválida para ${baseKey}`);
  }

  // Leer todas las piezas en paralelo
  const pieceKeys = Array.from({ length: meta.count }, (_, i) => `${baseKey}__c${i}`);
  const pieceResponses = await Promise.all(
    pieceKeys.map(k => fetchWithRetry(`${WORKER_URL}/store/${encodeURIComponent(k)}`, {
      method: 'GET',
      headers: getHeaders(),
    }))
  );

  const pieces = [];
  for (let i = 0; i < pieceResponses.length; i++) {
    const resp = pieceResponses[i];
    if (!resp.ok) throw new Error(`Pieza ${i} no encontrada para ${baseKey}`);
    const data = await resp.json();
    if (!Array.isArray(data) || !data.length) throw new Error(`Pieza ${i} vacía para ${baseKey}`);
    pieces.push(data[0].value);
  }

  const reconstructed = joinChunks(pieces);
  return JSON.parse(reconstructed);
}

function _findCommonPrefix(keys) {
  if (!keys.length) return '';
  let prefix = keys[0];
  for (let i = 1; i < keys.length; i++) {
    let j = 0;
    while (j < prefix.length && j < keys[i].length && prefix[j] === keys[i][j]) {
      j++;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  // Retroceder al último '_' para que sea un prefijo válido
  const lastUnderscore = prefix.lastIndexOf('_');
  return lastUnderscore > 0 ? prefix.slice(0, lastUnderscore + 1) : prefix;
}

// ─────────────────────────────────────────────────────────────────────────────
// HEALTH CHECK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Verifica salud del Worker D1
 * @returns {Promise<{ok: boolean, counts?: object, latencyMs?: number}>}
 */
export async function d1HealthCheck() {
  try {
    const t0 = Date.now();
    const response = await fetchWithRetry(`${WORKER_URL}/health`, {
      method: 'GET',
      headers: getHeaders(),
    });
    const latencyMs = Date.now() - t0;

    if (!response.ok) return { ok: false, latencyMs };
    const data = await response.json();
    return { ok: data.ok === true, counts: data.counts, latencyMs };
  } catch (err) {
    console.error('[d1Client] Health check failed:', err);
    return { ok: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SNAPSHOT MANUAL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Dispara snapshot manual en el Worker
 * @returns {Promise<{ok: boolean, snapshotKey?: string, manifest?: object}>}
 */
export async function d1TriggerSnapshot() {
  try {
    const response = await fetchWithRetry(`${WORKER_URL}/snapshot`, {
      method: 'POST',
      headers: getHeaders(),
    });
    return await response.json();
  } catch (err) {
    console.error('[d1Client] Trigger snapshot failed:', err);
    return { ok: false, error: err.message };
  }
}

/**
 * Lista snapshots disponibles
 * @returns {Promise<Array<{key: string, updated_at: string}>>}
 */
export async function d1ListSnapshots() {
  try {
    const response = await fetchWithRetry(`${WORKER_URL}/snapshot/list`, {
      method: 'GET',
      headers: getHeaders(),
    });
    return await response.json();
  } catch (err) {
    console.error('[d1Client] List snapshots failed:', err);
    return [];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// WRAPPERS DE ALTO NIVEL PARA CLAVES COMUNES
// ─────────────────────────────────────────────────────────────────────────────

export const D1_KEYS = {
  patients: (userId) => `siso_db_patients_${userId}`,
  patientsAlias: (userId) => `siso_patients_${userId}`,
  companies: 'siso_companies_drcucalon',
  companiesShared: 'siso_companies_shared',
  atencionesCerradas: 'siso_atenciones_cerradas',
  hcCompleta: (cc) => `siso_hc_completa_${cc}`,
  portalDoc: (cc) => `siso_portal_doc_${cc}`,
  portalCode: (code) => `siso_portal_${code}`,
  portalCV: (code) => `siso_portal_CV-${code}`,
  portalEmpresa: (nit) => `siso_portal_empresa_${nit}`,
  portalEmpresaAtenciones: (nit) => `siso_portal_empresa_atenciones_${nit}`,
  portalEmpresaDocs: (nit) => `siso_portal_empresa_docs_${nit}`,
  encuestas: 'siso_encuestas',
  encuestaResp: (token) => `siso_encuesta_resp_${token}`,
  informes: 'siso_informes',
  savedBills: (userId) => `siso_saved_bills_${userId}`,
  cartasCustodia: (userId) => `siso_cartas_custodia_${userId}`,
  doctorSignature: 'siso_doctor_signature',
  doctorData: (userId) => `siso_doctor_data_${userId}`,
  users: 'siso_users',
  agendados: (userId) => `siso_agendados_${userId}`,
  cajaMovs: (userId) => `siso_caja_movs_${userId}`,
  arl: (userId) => `siso_arl_${userId}`,
  mensajes: 'siso_mensajes',
};

// Helper para escribir arrays con merge usando las claves estándar
export async function d1MergePatients(userId, patients) {
  return d1WriteArrayMerge(D1_KEYS.patients(userId), patients, 'id');
}

export async function d1MergeCompanies(companies) {
  return d1WriteArrayMerge(D1_KEYS.companies, companies, 'nit');
}

export async function d1MergeAtencionesCerradas(atenciones) {
  return d1WriteArrayMerge(D1_KEYS.atencionesCerradas, atenciones, 'id');
}

export async function d1MergePortalEmpresa(nit, docs) {
  return d1WriteArrayMerge(D1_KEYS.portalEmpresa(nit), docs, 'id');
}

export default {
  d1Get,
  d1Set,
  d1GetMany,
  d1Delete,
  d1WriteArrayMerge,
  d1WriteArrayMergeWithLocal,
  d1HealthCheck,
  d1TriggerSnapshot,
  d1ListSnapshots,
  D1_KEYS,
  d1MergePatients,
  d1MergeCompanies,
  d1MergeAtencionesCerradas,
  d1MergePortalEmpresa,
};