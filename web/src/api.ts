export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  })
  const data: any = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(data.error ?? `Request failed (${r.status})`), { status: r.status })
  return data as T
}

/** ₹ with Indian grouping. Paise in, string out. */
export const rs = (paise: number, keepPaise = false) => {
  const v = paise / 100
  return '₹' + v.toLocaleString('en-IN', { minimumFractionDigits: keepPaise && v % 1 ? 2 : 0, maximumFractionDigits: 2 })
}

export const istLabel = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''

export type Staff = { id: number; name: string; role: 'owner' | 'staff' | 'device' }
export type Item = { id: number; category_id: number; name: string; variant: string; price_paise: number; unit: 'pc' | 'kg' | 'sqft' | 'set' }
export type Care = { code: string; label: string; hint: string; price_paise: number; kind: 'care' | 'addon'; per: 'item' | 'kg' | 'order'; qty_mode: 'manual' | 'pcs' | 'kg'; services: string }
export type Catalog = { services: { id: number; code: string; name: string }[]; categories: { id: number; service_id: number; name: string }[]; items: Item[]; care: Care[]; staff: Staff[] }
