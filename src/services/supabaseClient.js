/**
 * supabaseClient.js — optional cloud backup for the vault (PostgREST, no SDK).
 *
 * The vault is local-first; this module only mirrors it to a single row in the
 * `railhorizon_vault` table when a project URL and a publishable (anon) key are configured
 * in Settings or through VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY.
 */
import { storage } from './storage.js';

const TABLE = 'railhorizon_vault';

function env() {
  try {
    return import.meta.env ?? {};
  } catch {
    return {};
  }
}

function deviceId() {
  let id = storage.get('device', null);
  if (!id) {
    id = globalThis.crypto?.randomUUID?.() ?? `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    storage.set('device', id);
  }
  return id;
}

export const cloud = {
  get config() {
    const saved = storage.get('cloud', {});
    const e = env();
    const url = String(saved.url || e.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const key = String(saved.key || e.VITE_SUPABASE_ANON_KEY || '').trim();
    return { url, key, configured: !!(url && key) };
  },
  save(url, key) {
    storage.set('cloud', { url: String(url).trim().replace(/\/+$/, ''), key: String(key).trim() });
    return this.config;
  },
  clear() {
    storage.remove('cloud');
  },
  deviceId,
  headers() {
    const { key } = this.config;
    return { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  },
  /** Returns { payload, updated_at } or null when this device has no row yet. */
  async pull() {
    const { url, configured } = this.config;
    if (!configured) throw new Error('Cloud sync is not configured');
    const res = await fetch(`${url}/rest/v1/${TABLE}?id=eq.${encodeURIComponent(deviceId())}&select=payload,updated_at&limit=1`, {
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const rows = await res.json();
    return rows[0] ?? null;
  },
  async push(payload) {
    const { url, configured } = this.config;
    if (!configured) throw new Error('Cloud sync is not configured');
    const res = await fetch(`${url}/rest/v1/${TABLE}?on_conflict=id`, {
      method: 'POST',
      headers: { ...this.headers(), Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: deviceId(), payload, updated_at: new Date().toISOString() }),
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return true;
  },
};

export const CLOUD_TABLE_SQL = `create table if not exists public.railhorizon_vault (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.railhorizon_vault enable row level security;
create policy "vault read" on public.railhorizon_vault for select using (true);
create policy "vault write" on public.railhorizon_vault for insert with check (true);
create policy "vault update" on public.railhorizon_vault for update using (true) with check (true);`;
