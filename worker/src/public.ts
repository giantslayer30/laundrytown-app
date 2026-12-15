// Customer-facing order status page: /o/<token>. No login; token is unguessable.
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const rs = (p: number) => '₹' + (p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })
const STEPS = [['received', 'Received'], ['in_process', 'Cleaning'], ['ready', 'Ready'], ['delivered', 'Delivered']]

export function publicOrderPage(o: any) {
  const items = JSON.parse(o.items ?? '[]') as any[]
  const status = o.status === 'pickup' ? 'received' : o.status
  const idx = STEPS.findIndex(([k]) => k === status)
  const due = Math.max(0, o.total_paise - o.paid_paise)
  const when = o.due_at ? new Date(o.due_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(o.code)} · Laundry Town</title>
<style>
body{margin:0;font:16px/1.5 system-ui,-apple-system,sans-serif;background:#F6F3EC;color:#1C2430}
.w{max-width:440px;margin:0 auto;padding:24px 18px}
h1{font-size:15px;letter-spacing:.08em;text-transform:uppercase;margin:0 0 18px;color:#0E5E6F}
.card{background:#fff;border-radius:16px;padding:18px;margin-bottom:14px;box-shadow:0 1px 2px #0001}
.code{font-size:26px;font-weight:700}.muted{color:#6B7280;font-size:14px}
.steps{display:flex;gap:6px;margin-top:14px}.s{flex:1;text-align:center;font-size:12px;color:#9CA3AF}
.s i{display:block;height:6px;border-radius:3px;background:#E5E7EB;margin-bottom:6px}
.s.on{color:#0E5E6F;font-weight:600}.s.on i{background:#0E5E6F}
.row{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #F1EEE6}.row:last-child{border:0}
.tot{font-weight:700;font-size:18px}.due{color:#B4372B}
</style></head><body><div class="w">
<h1>Laundry Town</h1>
<div class="card"><div class="code">${esc(o.code)}</div><div class="muted">${esc(o.customer_name)}${when ? ' · ready by ' + esc(when) : ''}</div>
${o.status === 'cancelled' ? '<p class="due">This order was cancelled.</p>' : `<div class="steps">${STEPS.map(([, l], i) => `<div class="s ${i <= idx ? 'on' : ''}"><i></i>${l}</div>`).join('')}</div>`}
</div>
<div class="card">${items.map((it) => `<div class="row"><span>${esc(it.label)} × ${esc(it.qty)}${it.unit === 'kg' ? ' kg' : ''}</span><span>${rs(it.amount)}</span></div>`).join('') || '<div class="muted">Item details not available for this order.</div>'}
${o.discount_paise ? `<div class="row"><span>Discount</span><span>−${rs(o.discount_paise)}</span></div>` : ''}
<div class="row tot"><span>Total</span><span>${rs(o.total_paise)}</span></div>
${due > 0 ? `<div class="row due"><span>To pay</span><span>${rs(due)}</span></div>` : `<div class="row"><span>Paid</span><span>✓</span></div>`}
</div><p class="muted">Questions? Reply on WhatsApp.</p></div></body></html>`
}
