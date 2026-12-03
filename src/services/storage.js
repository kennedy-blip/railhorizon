/**
 * storage.js — tiny localStorage wrapper with quota-aware writes.
 * Every key is namespaced; failures (private mode, quota) degrade to in-memory use.
 */
const PREFIX = 'railhorizon:';
const memory = new Map();

function ls() {
  try {
    const s = globalThis.localStorage;
    if (!s) return null;
    const probe = `${PREFIX}__probe`;
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

export const storage = {
  available: !!ls(),
  get(key, fallback = null) {
    const s = ls();
    try {
      const raw = s ? s.getItem(PREFIX + key) : memory.get(PREFIX + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  /** Returns false when the value could not be persisted (e.g. storage quota). */
  set(key, value) {
    const raw = JSON.stringify(value);
    memory.set(PREFIX + key, raw);
    const s = ls();
    if (!s) return false;
    try {
      s.setItem(PREFIX + key, raw);
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    memory.delete(PREFIX + key);
    const s = ls();
    if (s) s.removeItem(PREFIX + key);
  },
  keys() {
    const s = ls();
    const out = [];
    if (!s) return [...memory.keys()].map((k) => k.slice(PREFIX.length));
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
    }
    return out;
  },
  bytes() {
    const s = ls();
    if (!s) return 0;
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) n += k.length + (s.getItem(k)?.length ?? 0);
    }
    return n * 2; // UTF-16 code units
  },
  clear() {
    for (const k of this.keys()) this.remove(k);
  },
};
