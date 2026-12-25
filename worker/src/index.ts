import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { publicOrderPage } from './public'
import { importSheet } from './fabklean'

type Env = { DB: D1Database; SETUP_CODE?: string }
type Staff = { id: number; name: string; role: 'owner' | 'staff' | 'device' }
type Vars = { staff: Staff }

const app = new Hono<{ Bindings: Env; Variables: Vars }>()

// ───────── helpers ─────────
const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
const rand = (n = 24) => {
  const b = crypto.getRandomValues(new Uint8Array(n))
  return btoa(String.fromCharCode(...b)).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' }[c]!))
}
async function hashPin(pin: string, salt?: string) {
  salt ??= rand(12)
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: 100_000 }, key, 256)
  return `${salt}$${btoa(String.fromCharCode(...new Uint8Array(bits)))}`
}
async function checkPin(pin: string, stored: string) {
  const [salt] = stored.split('$')
  const h = await hashPin(pin, salt)
  if (h.length !== stored.length) return false
  let d = 0
  for (let i = 0; i < h.length; i++) d |= h.charCodeAt(i) ^ stored.charCodeAt(i)
  return d === 0
}
const validPin = (p: unknown) => typeof p === 'string' && /^\d{4,6}$/.test(p)
const bad = (msg: string, status = 400) => Response.json({ error: msg }, { status })

async function event(db: D1Database, orderId: number, type: string, detail: string, staffId: number) {
  await db.prepare('INSERT INTO order_events (order_id,type,detail,staff_id) VALUES (?,?,?,?)')
    .bind(orderId, type, detail, staffId).run()
}

// ───────── public: customer order status link ─────────
app.get('/o/:token', async (c) => {
  const o = await c.env.DB.prepare(
    `SELECT o.*, (SELECT json_group_array(json_object('label',label,'qty',qty,'unit',unit,'amount',amount_paise))
                  FROM order_items WHERE order_id=o.id) AS items
     FROM orders o WHERE public_token=?`).bind(c.req.param('token')).first<any>()
  if (!o) return c.html('<p style="font-family:sans-serif;padding:2rem">Order not found.</p>', 404)
  return c.html(publicOrderPage(o))
})

// ───────── auth ─────────
const MAX_FAILS = 8, WINDOW_MIN = 15

app.get('/api/staff', async (c) => {
  const r = await c.env.DB.prepare('SELECT id,name,role,(pin_hash IS NOT NULL) AS has_pin FROM staff WHERE active=1 ORDER BY id').all()
  return c.json(r.results)
})

// First-time PIN for an owner, protected by SETUP_CODE (a secret set in Cloudflare)
app.post('/api/setup', async (c) => {
  const { staffId, pin, setupCode } = await c.req.json<any>()
  if (!c.env.SETUP_CODE || setupCode !== c.env.SETUP_CODE) return bad('Wrong setup code', 403)
  if (!validPin(pin)) return bad('PIN must be 4–6 digits')
  const s = await c.env.DB.prepare("SELECT * FROM staff WHERE id=? AND role='owner'").bind(staffId).first<any>()
  if (!s) return bad('Only owners can be set up this way', 403)
  if (s.pin_hash) return bad('PIN already set. Ask another owner to reset it.', 409)
  await c.env.DB.prepare('UPDATE staff SET pin_hash=? WHERE id=?').bind(await hashPin(pin), staffId).run()
  return c.json({ ok: true })
})

app.post('/api/login', async (c) => {
  const ip = c.req.header('cf-connecting-ip') ?? 'local'
  const db = c.env.DB
  const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString()
  const fails = await db.prepare('SELECT count(*) n FROM login_attempts WHERE ip=? AND at>?').bind(ip, since).first<number>('n')
  if ((fails ?? 0) >= MAX_FAILS) return bad(`Too many wrong PINs. Try again in ${WINDOW_MIN} minutes.`, 429)
  const { staffId, pin } = await c.req.json<any>()
  const s = await db.prepare('SELECT * FROM staff WHERE id=? AND active=1').bind(staffId).first<any>()
  if (!s || !s.pin_hash || !validPin(pin) || !(await checkPin(pin, s.pin_hash))) {
    await db.prepare('INSERT INTO login_attempts (ip) VALUES (?)').bind(ip).run()
    return bad('Wrong PIN', 401)
  }
  const token = rand(32)
  const days = s.role === 'device' ? 180 : 30
  await db.prepare('INSERT INTO sessions (token,staff_id,expires_at) VALUES (?,?,?)')
    .bind(token, s.id, new Date(Date.now() + days * 864e5).toISOString()).run()
  setCookie(c, 'lt_session', token, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: days * 86400 })
  return c.json({ id: s.id, name: s.name, role: s.role })
})

app.use('/api/*', async (c, next) => {
  const p = c.req.path
  if (p === '/api/login' || p === '/api/staff' || p === '/api/setup') return next()
  const token = getCookie(c, 'lt_session')
  if (!token) return bad('Not signed in', 401)
  const s = await c.env.DB.prepare(
    `SELECT st.id, st.name, st.role FROM sessions se JOIN staff st ON st.id=se.staff_id
     WHERE se.token=? AND se.expires_at>? AND st.active=1`).bind(token, now()).first<Staff>()
  if (!s) return bad('Session expired', 401)
  c.set('staff', s)
  await next()
})

app.get('/api/me', (c) => c.json(c.get('staff')))

// Check a staff PIN without changing who is signed in (used to leave customer check-in mode)
app.post('/api/pin-check', async (c) => {
  const ip = c.req.header('cf-connecting-ip') ?? 'local'
  const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString()
  const fails = await c.env.DB.prepare('SELECT count(*) n FROM login_attempts WHERE ip=? AND at>?').bind(ip, since).first<number>('n')
  if ((fails ?? 0) >= MAX_FAILS) return bad(`Too many wrong PINs. Try again in ${WINDOW_MIN} minutes.`, 429)
  const { pin } = await c.req.json<any>()
  const all = (await c.env.DB.prepare("SELECT pin_hash FROM staff WHERE active=1 AND role!='device' AND pin_hash IS NOT NULL").all<any>()).results
  for (const s of all) if (validPin(pin) && (await checkPin(pin, s.pin_hash))) return c.json({ ok: true })
  await c.env.DB.prepare('INSERT INTO login_attempts (ip) VALUES (?)').bind(ip).run()
  return bad('Wrong PIN', 401)
})
app.post('/api/logout', async (c) => {
  const t = getCookie(c, 'lt_session')
  if (t) await c.env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(t).run()
  deleteCookie(c, 'lt_session', { path: '/' })
  return c.json({ ok: true })
})

// Owners set or reset anyone's PIN
app.post('/api/staff/:id/pin', async (c) => {
  if (c.get('staff').role !== 'owner') return bad('Owners only', 403)
  const { pin } = await c.req.json<any>()
  if (!validPin(pin)) return bad('PIN must be 4–6 digits')
  await c.env.DB.prepare('UPDATE staff SET pin_hash=? WHERE id=?').bind(await hashPin(pin), c.req.param('id')).run()
  await c.env.DB.prepare('DELETE FROM sessions WHERE staff_id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// Owners only: money overviews, business billing, reports, settings.
// Staff see the bill of the order in front of them and their own collections for cash-up — nothing more.
const ownerOnly = async (c: any, next: any) => (c.get('staff').role === 'owner' ? next() : bad('Owners only', 403))
app.use('/api/reports/*', ownerOnly)
app.use('/api/invoices/*', ownerOnly)
app.use('/api/businesses/*', ownerOnly)
app.use('/api/settings/*', ownerOnly)

// ───────── catalogue ─────────
app.get('/api/catalog', async (c) => {
  const db = c.env.DB
  const [svc, cat, it, care, staff] = await db.batch([
    db.prepare('SELECT * FROM services WHERE active=1 ORDER BY sort'),
    db.prepare('SELECT * FROM categories ORDER BY sort'),
    db.prepare('SELECT * FROM items WHERE active=1 ORDER BY sort'),
    db.prepare('SELECT * FROM care_options WHERE active=1 ORDER BY sort'),
    db.prepare("SELECT id,name,role FROM staff WHERE active=1 AND role!='device' ORDER BY id"),
  ])
  return c.json({ services: svc.results, categories: cat.results, items: it.results, care: care.results, staff: staff.results })
})

app.patch('/api/items/:id', async (c) => {
  if (c.get('staff').role !== 'owner') return bad('Owners only', 403)
  const b = await c.req.json<any>()
  await c.env.DB.prepare('UPDATE items SET price_paise=COALESCE(?,price_paise), active=COALESCE(?,active) WHERE id=?')
    .bind(b.price_paise ?? null, b.active ?? null, c.req.param('id')).run()
  return c.json({ ok: true })
})

// ───────── customers ─────────
app.get('/api/customers', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  const digits = q.replace(/\D/g, '')
  const r = await c.env.DB.prepare(
    `SELECT c.*, (SELECT count(*) FROM orders WHERE customer_id=c.id) AS orders,
            (SELECT COALESCE(sum(total_paise-paid_paise),0) FROM orders WHERE customer_id=c.id AND status!='cancelled') AS due_paise
     FROM customers c
     WHERE (?='' OR c.name LIKE ? OR (?!='' AND c.phone LIKE ?))
     ORDER BY c.id DESC LIMIT 30`).bind(q, `%${q}%`, digits, `%${digits}%`).all()
  return c.json(r.results)
})

app.post('/api/customers', async (c) => {
  const b = await c.req.json<any>()
  if (!b.name?.trim()) return bad('Name is required')
  const phone = (b.phone ?? '').replace(/\D/g, '').replace(/^91(\d{10})$/, '$1')
  if (phone) {
    const dup = await c.env.DB.prepare('SELECT id,name FROM customers WHERE phone=?').bind(phone).first<any>()
    if (dup) return bad(`This number already belongs to ${dup.name}`, 409)
  }
  const r = await c.env.DB.prepare(
    'INSERT INTO customers (name,phone,address,notes,business_id) VALUES (?,?,?,?,?) RETURNING *')
    .bind(b.name.trim(), phone || null, b.address ?? '', b.notes ?? '', b.business_id ?? null).first()
  return c.json(r)
})

app.get('/api/customers/:id', async (c) => {
  const db = c.env.DB
  const cu = await db.prepare('SELECT * FROM customers WHERE id=?').bind(c.req.param('id')).first<any>()
  if (!cu) return bad('Customer not found', 404)
  const [prefs, rates, recent] = await db.batch([
    db.prepare('SELECT * FROM customer_prefs WHERE customer_id=?').bind(cu.id),
    db.prepare('SELECT item_id, price_paise FROM business_prices WHERE business_id=?').bind(cu.business_id ?? -1),
    db.prepare(`SELECT code,status,total_paise,paid_paise,placed_at FROM orders WHERE customer_id=? ORDER BY id DESC LIMIT 5`).bind(cu.id),
  ])
  const due = await db.prepare(`SELECT COALESCE(sum(total_paise-paid_paise),0) d FROM orders WHERE customer_id=? AND status!='cancelled'`).bind(cu.id).first<number>('d')
  return c.json({ ...cu, prefs: prefs.results, rates: rates.results, recent: recent.results, due_paise: due })
})

app.patch('/api/customers/:id', async (c) => {
  const b = await c.req.json<any>()
  const fields = ['name', 'phone', 'alt_phone', 'address', 'notes', 'business_id', 'needs_review'].filter((k) => k in b)
  if (!fields.length) return bad('Nothing to update')
  await c.env.DB.prepare(`UPDATE customers SET ${fields.map((f) => `${f}=?`).join(',')} WHERE id=?`)
    .bind(...fields.map((f) => b[f]), c.req.param('id')).run()
  return c.json({ ok: true })
})

// ───────── customer self check-in (shop iPad) ─────────
app.post('/api/checkins', async (c) => {
  const b = await c.req.json<any>()
  const phone = String(b.phone ?? '').replace(/\D/g, '').replace(/^91(\d{10})$/, '$1')
  if (!b.name?.trim() || phone.length !== 10) return bad('Please enter your name and a 10-digit mobile number')
  const existing = await c.env.DB.prepare('SELECT id FROM customers WHERE phone=?').bind(phone).first<number>('id')
  await c.env.DB.prepare('INSERT INTO self_checkins (name,phone,address,customer_id) VALUES (?,?,?,?)')
    .bind(b.name.trim().slice(0, 80), phone, String(b.address ?? '').slice(0, 300), existing ?? null).run()
  return c.json({ ok: true })   // never reveals whether the number already exists
})
app.get('/api/checkins', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT * FROM self_checkins WHERE status='waiting' AND at > ? ORDER BY id DESC`).bind(new Date(Date.now() - 3 * 3600e3).toISOString()).all()
  return c.json(r.results)
})
app.post('/api/checkins/:id/dismiss', async (c) => {
  await c.env.DB.prepare("UPDATE self_checkins SET status='dismissed' WHERE id=?").bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ───────── orders ─────────
const ORDER_LIST_SQL = `
  SELECT o.*, c.phone, c.address AS customer_address,
    (SELECT json_group_array(json_object('id',oi.id,'label',oi.label,'service',oi.service_code,'qty',oi.qty,'pcs',oi.pcs,'unit',oi.unit,'amount',oi.amount_paise))
       FROM order_items oi WHERE oi.order_id=o.id) AS items
  FROM orders o LEFT JOIN customers c ON c.id=o.customer_id`

const parseOrder = (o: any) => o && { ...o, items: JSON.parse(o.items ?? '[]') }

app.get('/api/board', async (c) => {
  const r = await c.env.DB.prepare(
    `${ORDER_LIST_SQL} WHERE o.status IN ('pickup','received','in_process','ready') ORDER BY o.urgent DESC, o.due_at IS NULL, o.due_at`).all()
  return c.json(r.results.map(parseOrder))
})

app.get('/api/orders', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  const status = c.req.query('status') ?? ''
  const r = await c.env.DB.prepare(
    `${ORDER_LIST_SQL} WHERE (?='' OR o.status=?) AND (?='' OR o.code LIKE ? OR o.customer_name LIKE ? OR c.phone LIKE ?)
     ORDER BY o.id DESC LIMIT 100`).bind(status, status, q, `%${q}%`, `%${q}%`, `%${q}%`).all()
  return c.json(r.results.map(parseOrder))
})

app.get('/api/orders/:code', async (c) => {
  const db = c.env.DB
  const o = parseOrder(await db.prepare(`${ORDER_LIST_SQL} WHERE o.code=?`).bind(c.req.param('code')).first())
  if (!o) return bad('Order not found', 404)
  const [pay, ev, ph] = await db.batch([
    db.prepare('SELECT p.*, s.name AS taken_by_name FROM payments p LEFT JOIN staff s ON s.id=p.taken_by WHERE order_id=? ORDER BY at').bind(o.id),
    db.prepare('SELECT e.*, s.name AS staff_name FROM order_events e LEFT JOIN staff s ON s.id=e.staff_id WHERE order_id=? ORDER BY at').bind(o.id),
    db.prepare('SELECT id,caption,at FROM order_photos WHERE order_id=? ORDER BY at').bind(o.id),
  ])
  return c.json({ ...o, payments: pay.results, events: ev.results, photos: ph.results })
})

type AddonIn = { code: string; qty?: number; qty_mode?: 'manual' | 'pcs' | 'kg' }
type LineIn = { item_id: number; qty: number; pcs?: number; unit_paise?: number; note?: string
  care?: string[]; colour?: string; damage?: string; stains?: string; addons?: AddonIn[] }

app.post('/api/orders', async (c) => {
  const db = c.env.DB, me = c.get('staff')
  const b = await c.req.json<any>()
  const cust = await db.prepare('SELECT * FROM customers WHERE id=?').bind(b.customer_id).first<any>()
  if (!cust) return bad('Pick a customer first')
  const lines: LineIn[] = b.items ?? []
  if (!lines.length) return bad('Add at least one item')

  // Prices always come from the server: business rate card first, then the price list. Owners may override.
  const ids = lines.map((l) => l.item_id)
  const rows = (await db.prepare(
    `SELECT i.*, s.code AS service_code, bp.price_paise AS biz_price FROM items i
     JOIN categories c ON c.id=i.category_id JOIN services s ON s.id=c.service_id
     LEFT JOIN business_prices bp ON bp.item_id=i.id AND bp.business_id=?
     WHERE i.id IN (${ids.map(() => '?').join(',')})`).bind(cust.business_id ?? -1, ...ids).all<any>()).results
  const byId = new Map(rows.map((r) => [r.id, r]))
  const care = new Map(((await db.prepare('SELECT * FROM care_options WHERE active=1').all<any>()).results).map((o) => [o.code, o]))
  const mult = b.express ? 1.5 : 1

  const addonRows: { line: number | null; code: string; label: string; qty: number; mode: string; unit: number; amount: number }[] = []
  const addAddon = (line: number | null, a: AddonIn, linePcs: number, lineKg: number) => {
    const o = care.get(a.code)
    if (!o || o.kind !== 'addon') throw new Error(`Unknown add-on ${a.code}`)
    const mode = a.qty_mode ?? o.qty_mode
    const qty = mode === 'pcs' ? linePcs : mode === 'kg' ? lineKg : Math.max(0.5, Number(a.qty) || 1)
    const amount = Math.round(o.price_paise * qty)
    addonRows.push({ line, code: o.code, label: o.label, qty, mode, unit: o.price_paise, amount })
    return amount
  }

  let subtotal = 0, pcs = 0
  const prepared = lines.map((l, idx) => {
    const it = byId.get(l.item_id)
    if (!it) throw new Error(`Unknown item ${l.item_id}`)
    const qty = Math.max(0.1, Number(l.qty) || 1)
    const base = it.biz_price ?? it.price_paise
    const unit = me.role === 'owner' && l.unit_paise != null ? Math.round(l.unit_paise) : base
    const amount = Math.round(unit * qty * mult)
    const p = Math.max(1, Math.round(l.pcs ?? (it.unit === 'pc' ? qty : 1)))
    subtotal += amount; pcs += p
    for (const a of l.addons ?? []) subtotal += addAddon(idx, a, p, it.unit === 'kg' ? qty : 0)
    const careCodes = (l.care ?? []).filter((c) => care.get(c)?.kind === 'care')
    return { it, qty, unit, amount, pcs: p, note: l.note ?? '', care: careCodes.join(','), colour: l.colour ?? '', damage: l.damage ?? '', stains: l.stains ?? '' }
  })
  const totalKg = prepared.filter((p) => p.it.unit === 'kg').reduce((a, p) => a + p.qty, 0)
  for (const a of b.addons ?? []) subtotal += addAddon(null, a, pcs, totalKg)

  const discount = Math.min(subtotal, Math.max(0, Math.round(b.discount_paise ?? 0)))
  if (discount && me.role !== 'owner' && discount > subtotal * 0.2) return bad('Discounts over 20% need an owner')
  const total = subtotal - discount

  const n = await db.prepare(`UPDATE counters SET value=value+1 WHERE name='order_code' RETURNING value`).first<number>('value')
  const code = `LT-${n}`
  const silk = prepared.some((p) => /wet_wash_ok|hand_wash/.test(p.care)) ? 1 : b.silk ? 1 : 0
  const order = await db.prepare(
    `INSERT INTO orders (code,customer_id,customer_name,business_id,status,channel,express,urgent,silk,chem,chem_at,tags,notes,
       due_at,pcs,bags,hangers,subtotal_paise,discount_paise,discount_label,total_paise,created_by,assigned_to,public_token,self_checkin_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`).bind(
      code, cust.id, cust.name, cust.business_id, b.status === 'pickup' ? 'pickup' : 'received', b.channel ?? 'walk_in',
      b.express ? 1 : 0, b.urgent ? 1 : 0, silk, b.chem ? 1 : 0, b.chem ? now() : null,
      b.tags ?? '', b.notes ?? '', b.due_at ?? null, pcs, b.bags ?? 0, b.hangers ?? 0,
      subtotal, discount, b.discount_label ?? '', total, me.id, b.assigned_to ?? null, rand(9), b.self_checkin_id ?? null).first<number>('id')

  const itemIds = await db.batch(prepared.map((p) => db.prepare(
    `INSERT INTO order_items (order_id,item_id,service_code,label,qty,pcs,unit,unit_paise,amount_paise,note,care,colour,damage,stains)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(order, p.it.id, p.it.service_code, p.it.variant ? `${p.it.name} · ${p.it.variant}` : p.it.name,
      p.qty, p.pcs, p.it.unit, p.unit, p.amount, p.note, p.care, p.colour, p.damage, p.stains)))
  const lineIds = itemIds.map((r: any) => r.results[0].id)
  const stmts = addonRows.map((a) => db.prepare(
    'INSERT INTO order_addons (order_id,order_item_id,code,label,qty,qty_mode,unit_paise,amount_paise) VALUES (?,?,?,?,?,?,?,?)')
    .bind(order, a.line == null ? null : lineIds[a.line], a.code, a.label, a.qty, a.mode, a.unit, a.amount))
  stmts.push(db.prepare('INSERT INTO order_events (order_id,type,detail,staff_id) VALUES (?,?,?,?)')
    .bind(order, 'created', `${pcs} pcs · ₹${(total / 100).toFixed(2)}`, me.id))
  if (b.self_checkin_id) stmts.push(db.prepare("UPDATE self_checkins SET status='used', customer_id=? WHERE id=?").bind(cust.id, b.self_checkin_id))
  await db.batch(stmts)
  if (b.payment?.amount_paise > 0) await addPayment(db, order!, cust.id, b.payment, me.id)
  return c.json({ code, total_paise: total, public_token: undefined })
})

app.post('/api/import/fabklean', async (c) => {
  const me = c.get('staff')
  if (me.role !== 'owner') return bad('Only owners can load the Fabklean sheet', 403)
  const b = await c.req.json<any>()
  if (!Array.isArray(b.rows) || !b.rows.length) return bad('No orders found in that file')
  if (b.rows.length > 2000) return bad('That file has more than 2,000 orders. Export only the pending ones.')
  return c.json(await importSheet(c.env.DB, b.rows, me.id, { dry: b.dry !== false, close: Array.isArray(b.close) ? b.close.map(String) : [] }))
})

const STATUS = ['pickup', 'received', 'in_process', 'ready', 'delivered', 'cancelled']

app.patch('/api/orders/:code', async (c) => {
  const db = c.env.DB, me = c.get('staff')
  const o = await db.prepare('SELECT * FROM orders WHERE code=?').bind(c.req.param('code')).first<any>()
  if (!o) return bad('Order not found', 404)
  const b = await c.req.json<any>()
  const set: string[] = [], vals: any[] = [], log: string[] = []
  if (b.status && b.status !== o.status) {
    if (!STATUS.includes(b.status)) return bad('Unknown status')
    if (b.status === 'cancelled' && me.role !== 'owner') return bad('Only owners can cancel', 403)
    set.push('status=?'); vals.push(b.status); log.push(`${o.status} → ${b.status}`)
    if (b.status === 'ready') { set.push('ready_at=?'); vals.push(now()) }
    if (b.status === 'delivered') { set.push('delivered_at=?'); vals.push(now()) }
  }
  for (const k of ['urgent', 'silk', 'express'] as const) {
    if (k in b && Number(!!b[k]) !== o[k]) { set.push(`${k}=?`); vals.push(b[k] ? 1 : 0); log.push(`${k} ${b[k] ? 'on' : 'off'}`) }
  }
  if ('chem' in b && Number(!!b.chem) !== o.chem) {
    set.push('chem=?', 'chem_at=?'); vals.push(b.chem ? 1 : 0, b.chem ? now() : null); log.push(`dipped ${b.chem ? 'on' : 'off'}`)
  }
  for (const k of ['chem_note', 'notes', 'due_at', 'tags', 'bags', 'hangers', 'assigned_to'] as const) {
    if (k in b && b[k] !== o[k]) { set.push(`${k}=?`); vals.push(b[k]); log.push(`${k} updated`) }
  }
  if (!set.length) return c.json({ ok: true })
  await db.prepare(`UPDATE orders SET ${set.join(',')} WHERE id=?`).bind(...vals, o.id).run()
  await event(db, o.id, b.status ? 'status' : 'edit', log.join(', '), me.id)
  return c.json({ ok: true })
})

const MODES = ['gpay', 'vyapaar', 'cash', 'card', 'phonepe', 'paytm', 'other']
async function addPayment(db: D1Database, orderId: number, customerId: number, p: any, staffId: number) {
  if (!MODES.includes(p.mode)) throw new Error('Unknown payment mode')
  const amt = Math.round(p.amount_paise)               // goes against the bill
  const extra = Math.max(0, Math.round(p.extra_paise ?? 0))  // "keep the change"
  const tendered = p.tendered_paise != null ? Math.round(p.tendered_paise) : null
  const change = tendered != null ? Math.max(0, tendered - amt - extra) : 0
  await db.batch([
    db.prepare('INSERT INTO payments (order_id,customer_id,amount_paise,mode,ref,tendered_paise,change_paise,extra_paise,taken_by) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(orderId, customerId, amt, p.mode, p.ref ?? '', tendered, change, extra, staffId),
    db.prepare('UPDATE orders SET paid_paise=paid_paise+? WHERE id=?').bind(amt, orderId),
    db.prepare('INSERT INTO order_events (order_id,type,detail,staff_id) VALUES (?,?,?,?)')
      .bind(orderId, 'payment', `₹${(amt / 100).toFixed(2)} via ${p.mode}${extra ? ` (+₹${(extra / 100).toFixed(2)} extra)` : ''}${change ? ` · change ₹${(change / 100).toFixed(2)}` : ''}`, staffId),
  ])
}

app.post('/api/orders/:code/payments', async (c) => {
  const o = await c.env.DB.prepare('SELECT id,customer_id FROM orders WHERE code=?').bind(c.req.param('code')).first<any>()
  if (!o) return bad('Order not found', 404)
  const p = await c.req.json<any>()
  if (!(p.amount_paise > 0)) return bad('Enter an amount')
  await addPayment(c.env.DB, o.id, o.customer_id, p, c.get('staff').id)
  return c.json({ ok: true })
})

// ───────── today's numbers ─────────
app.get('/api/summary', async (c) => {
  const me = c.get('staff')
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10) // IST date
  const start = new Date(`${day}T00:00:00+05:30`).toISOString()
  const db = c.env.DB
  if (me.role !== 'owner') {
    // Staff: only what they personally collected today, for cash-up.
    const mine = await db.prepare('SELECT mode, sum(amount_paise) t, sum(extra_paise) extra FROM payments WHERE at>=? AND taken_by=? GROUP BY mode').bind(start, me.id).all()
    return c.json({ date: day, scope: 'mine', payments: mine.results })
  }
  const [orders, pay, due] = await db.batch([
    db.prepare('SELECT count(*) n, COALESCE(sum(total_paise),0) t FROM orders WHERE placed_at>=? AND legacy=0').bind(start),
    db.prepare('SELECT mode, sum(amount_paise) t, sum(extra_paise) extra FROM payments WHERE at>=? GROUP BY mode').bind(start),
    db.prepare(`SELECT COALESCE(sum(total_paise-paid_paise),0) t FROM orders WHERE status!='cancelled' AND business_id IS NULL`),
  ])
  return c.json({ date: day, scope: 'shop', orders: orders.results[0], payments: pay.results, walkin_due_paise: (due.results[0] as any).t })
})

app.onError((err, c) => {
  console.error(err)
  return c.json({ error: err.message || 'Something went wrong' }, 500)
})

export default app
