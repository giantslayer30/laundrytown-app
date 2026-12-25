// Load Fabklean's pending-orders sheet, so nobody types an order twice.
// D1's free plan allows few statements per request, so each step handles the whole sheet at once via json_each.

export type SheetRow = {
  code: string; placed: string; due: string; fid: string; name: string; phone: string; address: string; notes: string
  services: string[]; pcs: number; subtotal: number; discount: number; total: number; paid: number
}

const SERVICES: Record<string, [code: string, label: string]> = {
  'DRY CLEAN': ['DC', 'Dry Clean'], 'STEAM IRON': ['SI', 'Steam Iron'], 'LT LITE': ['LL', 'LT Lite (Wash)'],
  'HOME CARE': ['HC', 'Home Care'], 'SHOE CARE': ['SC', 'Shoe Care'], 'BAG CARE': ['BC', 'Bag Care'],
  RESTORATION: ['R', 'Restoration'], 'HOTEL B2B': ['HB', 'Hotel B2B'], 'PG WASHING': ['PG', 'PG Washing'],
}

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max)
const paise = (v: unknown) => Math.max(0, Math.round((Number(v) || 0) * 100))
/** "2026-12-31 12:37" or "2026-12-31", Indian time, to UTC. Null if it isn't a date. */
function utc(v: unknown) {
  const m = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(String(v ?? '').trim())
  const t = m ? new Date(`${m[1]}T${m[2] ?? '00:00'}:00+05:30`) : null
  return t && !isNaN(+t) ? t.toISOString().replace('.000Z', 'Z') : null
}

function clean(rows: SheetRow[]) {
  const good = new Map<string, any>(), skipped: string[] = []
  for (const r of rows) {
    const code = text(r.code, 20), name = text(r.name, 80), placed = utc(r.placed)
    if (!/^LT-\d+$/.test(code) || !name || !placed) { skipped.push(code || '(no order number)'); continue }
    const svc = (Array.isArray(r.services) ? r.services : []).map((s) => text(s, 40)).filter(Boolean)
    const phone = text(r.phone, 20).replace(/\D/g, '').replace(/^91(\d{10})$/, '$1')
    good.set(code, {
      code, name, placed, due: utc(r.due), phone, address: text(r.address, 300), notes: text(r.notes, 500),
      fid: text(r.fid, 30) || (phone ? `phone:${phone}` : `order:${code}`),
      // Unknown services keep their Fabklean name rather than being guessed at.
      service: svc.map((s) => SERVICES[s.toUpperCase()]?.[0] ?? '').filter(Boolean).join('+'),
      label: svc.map((s) => SERVICES[s.toUpperCase()]?.[1] ?? s).join(' + ') || 'Service not in the sheet',
      pcs: Math.max(0, Math.round(Number(r.pcs) || 0)),
      subtotal: paise(r.subtotal), discount: paise(r.discount), total: paise(r.total), paid: paise(r.paid),
    })
  }
  return { good: [...good.values()], skipped }
}

export async function importSheet(db: D1Database, rows: SheetRow[], staffId: number, opts: { dry: boolean; close: string[] }) {
  const { good, skipped } = clean(rows)
  const sheet = JSON.stringify(good)
  const known = (await db.prepare(
    `SELECT code, customer_name, status, legacy FROM orders
     WHERE code IN (SELECT value->>'code' FROM json_each(?1)) OR (legacy=1 AND status NOT IN ('delivered','cancelled'))`)
    .bind(sheet).all<{ code: string; customer_name: string; status: string; legacy: number }>()).results
  const inSheet = new Set(good.map((r) => r.code)), byCode = new Map(known.map((o) => [o.code, o]))
  const result = {
    added: good.filter((r) => !byCode.has(r.code)).length,
    refreshed: known.filter((o) => inSheet.has(o.code) && o.legacy && !['delivered', 'cancelled'].includes(o.status)).length,
    // Finished here but still pending in Fabklean, or a number the app itself used: left alone.
    untouched: known.filter((o) => inSheet.has(o.code) && (!o.legacy || ['delivered', 'cancelled'].includes(o.status))).map((o) => o.code),
    missing: known.filter((o) => !inSheet.has(o.code)).map((o) => ({ code: o.code, name: o.customer_name })),
    skipped,
  }
  if (opts.dry || !good.length) return result

  const gone = new Set(result.missing.map((m) => m.code))
  const close = JSON.stringify(opts.close.filter((c) => gone.has(c)))
  const open = `legacy=1 AND status NOT IN ('delivered','cancelled')`
  await db.batch([
    // Someone already in the app with the same number is the same customer.
    db.prepare(
      `UPDATE customers SET fabklean_id=r.value->>'fid' FROM json_each(?1) r
       WHERE customers.fabklean_id IS NULL AND customers.phone=r.value->>'phone' AND customers.phone!=''
         AND customers.id=(SELECT min(id) FROM customers c WHERE c.phone=customers.phone)
         AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.fabklean_id=r.value->>'fid')`).bind(sheet),
    db.prepare(
      `INSERT INTO customers (name,phone,address,source,fabklean_id)
       SELECT value->>'name', NULLIF(value->>'phone',''), max(value->>'address'), 'fabklean', value->>'fid' FROM json_each(?1)
       WHERE value->>'fid' NOT IN (SELECT fabklean_id FROM customers WHERE fabklean_id IS NOT NULL) GROUP BY value->>'fid'`).bind(sheet),
    // Money and dates follow Fabklean; the stage and sorting set in the app are kept.
    db.prepare(
      `UPDATE orders SET due_at=r.value->>'due', notes=r.value->>'notes', pcs=r.value->>'pcs', subtotal_paise=r.value->>'subtotal',
         discount_paise=r.value->>'discount', total_paise=r.value->>'total', paid_paise=max(paid_paise, r.value->>'paid')
       FROM json_each(?1) r WHERE orders.code=r.value->>'code' AND ${open}`).bind(sheet),
    db.prepare(
      `UPDATE order_items SET service_code=r.value->>'service', label=r.value->>'label', pcs=r.value->>'pcs',
         unit_paise=r.value->>'subtotal', amount_paise=r.value->>'subtotal'
       FROM json_each(?1) r, orders o WHERE o.code=r.value->>'code' AND o.${open.replace(' AND ', ' AND o.')} AND order_items.order_id=o.id`).bind(sheet),
    db.prepare(
      `INSERT INTO orders (code,customer_id,customer_name,status,notes,placed_at,due_at,pcs,subtotal_paise,discount_paise,total_paise,paid_paise,created_by,legacy)
       SELECT value->>'code', (SELECT min(id) FROM customers WHERE fabklean_id=value->>'fid'), value->>'name', 'received', value->>'notes', value->>'placed',
         value->>'due', value->>'pcs', value->>'subtotal', value->>'discount', value->>'total', value->>'paid', ?2, 1
       FROM json_each(?1) WHERE value->>'code' NOT IN (SELECT code FROM orders)`).bind(sheet, staffId),
    db.prepare(
      `INSERT INTO order_items (order_id,service_code,label,qty,pcs,unit_paise,amount_paise)
       SELECT o.id, value->>'service', value->>'label', 1, value->>'pcs', value->>'subtotal', value->>'subtotal'
       FROM json_each(?1) JOIN orders o ON o.code=value->>'code'
       WHERE o.legacy=1 AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.id)`).bind(sheet),
    db.prepare(
      `INSERT INTO order_events (order_id,type,detail,staff_id)
       SELECT o.id, 'created', 'Loaded from Fabklean', ?2 FROM json_each(?1) JOIN orders o ON o.code=value->>'code'
       WHERE o.legacy=1 AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id=o.id)`).bind(sheet, staffId),
    db.prepare(
      `INSERT INTO order_events (order_id,type,detail,staff_id)
       SELECT id, 'status', status||' → delivered, finished in Fabklean', ?2 FROM orders WHERE ${open} AND code IN (SELECT value FROM json_each(?1))`).bind(close, staffId),
    db.prepare(
      `UPDATE orders SET status='delivered', delivered_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'), paid_paise=total_paise
       WHERE ${open} AND code IN (SELECT value FROM json_each(?1))`).bind(close),
  ])
  return result
}
