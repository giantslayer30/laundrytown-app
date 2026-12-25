import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { api, rs, istLabel, type Catalog, type Care, type Item, type Staff } from '../api'
import { PaySheet } from './PaySheet'

type AddonSel = { code: string; qty: number; qty_mode: 'manual' | 'pcs' | 'kg' }
type Line = { key: number; item: Item; qty: number; pcs: number; care: string[]; addons: AddonSel[]; colour: string; damage: string; stains: string; note: string }
type Customer = { id: number; name: string; phone: string | null; address: string; notes: string; business_id: number | null; needs_review: string
  prefs?: { care: string; applies_to: string }[]; rates?: { item_id: number; price_paise: number }[]; due_paise?: number; recent?: any[] }
type Checkin = { id: number; name: string; phone: string; address: string; customer_id: number | null; at: string }

let keySeq = 1
const DUE_PRESETS = [
  { label: 'Today 7 pm', at: (d: Date) => setIST(d, 0, 19) },
  { label: 'Tomorrow 6 pm', at: (d: Date) => setIST(d, 1, 18) },
  { label: 'In 2 days', at: (d: Date) => setIST(d, 2, 18) },
  { label: 'In 3 days', at: (d: Date) => setIST(d, 3, 18) },
]
function setIST(from: Date, addDays: number, hour: number) {
  const ist = new Date(from.getTime() + 5.5 * 3600e3)
  ist.setUTCDate(ist.getUTCDate() + addDays); ist.setUTCHours(hour, 0, 0, 0)
  return new Date(ist.getTime() - 5.5 * 3600e3).toISOString()
}

export function Counter({ me }: { me: Staff }) {
  const [cat, setCat] = useState<Catalog | null>(null)
  const [svc, setSvc] = useState<number>(1)
  const [cust, setCust] = useState<Customer | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [orderAddons, setOrderAddons] = useState<AddonSel[]>([])
  const [express, setExpress] = useState(false)
  const [urgent, setUrgent] = useState(false)
  const [due, setDue] = useState<string>(() => setIST(new Date(), 2, 18))
  const [notes, setNotes] = useState('')
  const [checkinId, setCheckinId] = useState<number | null>(null)
  const [pickVariants, setPickVariants] = useState<Item[] | null>(null)
  const [askQty, setAskQty] = useState<{ item: Item; line?: Line } | null>(null)
  const [editLine, setEditLine] = useState<Line | null>(null)
  const [newCust, setNewCust] = useState<Partial<Customer> | null>(null)
  const [saved, setSaved] = useState<{ code: string; total_paise: number } | null>(null)
  const [paying, setPaying] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => { api<Catalog>('/catalog').then(setCat).catch((e) => setErr(e.message)) }, [])
  const care = useMemo(() => new Map((cat?.care ?? []).map((c) => [c.code, c])), [cat])
  const svcOf = (it: Item) => cat!.categories.find((c) => c.id === it.category_id)!.service_id
  const svcCode = (it: Item) => cat!.services.find((s) => s.id === svcOf(it))!.code
  const price = (it: Item) => cust?.rates?.find((r) => r.item_id === it.id)?.price_paise ?? it.price_paise

  // ── customer ──
  async function chooseCustomer(id: number) {
    const c = await api<Customer>(`/customers/${id}`)
    setCust(c)
    // Standing instructions: order-level add-ons go straight on; item-level ones apply when a matching item is added.
    const orderLevel = (c.prefs ?? []).filter((p) => !p.applies_to && care.get(p.care)?.kind === 'addon')
    setOrderAddons(orderLevel.map((p) => ({ code: p.care, qty: 1, qty_mode: care.get(p.care)!.qty_mode })))
  }
  function prefsFor(it: Item) {
    const list = (cust?.prefs ?? []).filter((p) => p.applies_to && it.name.toLowerCase().includes(p.applies_to.toLowerCase()))
    return {
      care: list.filter((p) => care.get(p.care)?.kind === 'care').map((p) => p.care),
      addons: list.filter((p) => care.get(p.care)?.kind === 'addon').map((p) => ({ code: p.care, qty: 1, qty_mode: care.get(p.care)!.qty_mode })),
    }
  }

  // ── items ──
  const groups = useMemo(() => {
    if (!cat) return []
    return cat.categories.filter((c) => c.service_id === svc).map((c) => {
      const items = cat.items.filter((i) => i.category_id === c.id)
      const byName = new Map<string, Item[]>()
      for (const i of items) byName.set(i.name, [...(byName.get(i.name) ?? []), i])
      return { cat: c, tiles: [...byName.values()] }
    }).filter((g) => g.tiles.length)
  }, [cat, svc])

  function tapTile(variants: Item[]) {
    if (variants.length > 1) return setPickVariants(variants)
    addItem(variants[0])
  }
  function addItem(it: Item) {
    setPickVariants(null)
    if (it.unit !== 'pc') return setAskQty({ item: it })
    const existing = lines.find((l) => l.item.id === it.id && !l.colour && !l.damage && !l.stains && !l.note)
    if (existing) return setLines(lines.map((l) => (l === existing ? { ...l, qty: l.qty + 1, pcs: l.pcs + 1 } : l)))
    const p = prefsFor(it)
    setLines([...lines, { key: keySeq++, item: it, qty: 1, pcs: 1, care: p.care, addons: p.addons, colour: '', damage: '', stains: '', note: '' }])
  }
  const bump = (l: Line, d: number) => setLines(lines.flatMap((x) => {
    if (x !== l) return [x]
    if (x.item.unit !== 'pc') return d < 0 ? [] : [x]
    const q = x.qty + d
    return q <= 0 ? [] : [{ ...x, qty: q, pcs: Math.max(1, x.pcs + d) }]
  }))

  // ── money (mirrors the server; the server is the source of truth) ──
  const addonAmt = (a: AddonSel, pcs: number, kg: number) => {
    const o = care.get(a.code); if (!o) return 0
    const q = a.qty_mode === 'pcs' ? pcs : a.qty_mode === 'kg' ? kg : a.qty
    return Math.round(o.price_paise * q)
  }
  const mult = express ? 1.5 : 1
  const subtotal = lines.reduce((s, l) => s + Math.round(price(l.item) * l.qty * mult)
    + l.addons.reduce((a, x) => a + addonAmt(x, l.pcs, l.item.unit === 'kg' ? l.qty : 0), 0), 0)
  const totalPcs = lines.reduce((s, l) => s + l.pcs, 0)
  const totalKg = lines.filter((l) => l.item.unit === 'kg').reduce((s, l) => s + l.qty, 0)
  const total = subtotal + orderAddons.reduce((s, a) => s + addonAmt(a, totalPcs, totalKg), 0)

  async function save() {
    if (!cust) return setErr('Pick a customer first')
    setBusy(true); setErr('')
    try {
      const r = await api<{ code: string; total_paise: number }>('/orders', { body: {
        customer_id: cust.id, express, urgent, due_at: due, notes, self_checkin_id: checkinId,
        items: lines.map((l) => ({ item_id: l.item.id, qty: l.qty, pcs: l.pcs, care: l.care, addons: l.addons, colour: l.colour, damage: l.damage, stains: l.stains, note: l.note })),
        addons: orderAddons,
      } })
      setSaved(r)
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  function reset() {
    setCust(null); setLines([]); setOrderAddons([]); setExpress(false); setUrgent(false); setNotes(''); setCheckinId(null)
    setDue(setIST(new Date(), 2, 18)); setSaved(null); setPaying(false); setErr('')
  }

  if (!cat) return <main class="counter"><p class="muted">{err || 'Loading price list…'}</p></main>

  if (saved) return (
    <main class="done">
      <p class="muted">Order saved for {cust?.name}</p>
      <div class="code-xl">{saved.code}</div>
      <div class="grand num">{rs(saved.total_paise, true)}</div>
      <div class="wrap" style="justify-content:center">
        <button class="btn primary" onClick={() => setPaying(true)}>Take payment</button>
        <button class="btn" onClick={reset}>Pay later · new order</button>
      </div>
      {paying && <PaySheet code={saved.code} due={saved.total_paise} onClose={() => setPaying(false)} onPaid={reset} />}
    </main>
  )

  return (
    <main class="counter">
      <section class="catalog" aria-label="Price list">
        <div class="svc-tabs" role="group" aria-label="Service">
          {cat.services.map((s) => <button aria-pressed={svc === s.id} onClick={() => setSvc(s.id)}>{s.name}</button>)}
        </div>
        <div class="grid-scroll">
          {groups.map((g) => (
            <div>
              <div class="cat-name">{g.cat.name}</div>
              <div class="tiles">
                {g.tiles.map((vs) => {
                  const count = lines.filter((l) => vs.some((v) => v.id === l.item.id)).reduce((s, l) => s + (l.item.unit === 'pc' ? l.qty : 1), 0)
                  const lo = Math.min(...vs.map(price))
                  return (
                    <button class={`tile ${count ? 'has-count' : ''}`} onClick={() => tapTile(vs)}>
                      <b>{vs[0].name}</b>
                      <span class="num">{vs.length > 1 ? 'from ' : ''}{rs(lo, true)}{vs[0].unit === 'kg' ? '/kg' : vs[0].unit === 'sqft' ? '/sqft' : ''}</span>
                      {count > 0 && <span class="count">{count}</span>}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      <aside class="tag ticket" aria-label="Order">
        <div class="ticket-head">
          {cust ? (
            <div class="row">
              <div>
                <div style="font-weight:700;font-size:20px">{cust.name}</div>
                <div class="muted small num" style="font-size:17px">{cust.phone ?? 'no phone'}{cust.notes ? ` · ${cust.notes}` : ''}</div>
                {!!cust.due_paise && cust.due_paise > 0 && <div class="small" style="color:var(--overdue);font-weight:700">Owes {rs(cust.due_paise, true)} from earlier</div>}
              </div>
              <button class="btn quiet" onClick={() => { setCust(null); setOrderAddons([]) }}>Change</button>
            </div>
          ) : <CustomerSearch onPick={chooseCustomer} onNew={(seed) => setNewCust(seed)} onCheckin={(c) => {
                setCheckinId(c.id)
                if (c.customer_id) chooseCustomer(c.customer_id)
                else setNewCust({ name: c.name, phone: c.phone, address: c.address })
              }} />}
        </div>

        <div class="ticket-lines">
          {!lines.length && <p class="empty muted">Tap items on the left to add them.</p>}
          {lines.map((l) => (
            <div class="line">
              <div>
                <div class="name">{l.item.name}{l.item.variant ? ` · ${l.item.variant}` : ''}</div>
                <div class="muted small num" style="font-size:16px">
                  {l.item.unit === 'kg' ? `${l.qty} kg · ${l.pcs} pcs` : `${l.qty} × ${rs(price(l.item), true)}`}
                </div>
              </div>
              <div class="stepper">
                <button aria-label="Less" onClick={() => bump(l, -1)}>−</button>
                {l.item.unit === 'pc' ? <span class="num">{l.qty}</span> : <button aria-label="Edit weight" onClick={() => setAskQty({ item: l.item, line: l })} style="width:auto;padding:0 10px">✎</button>}
                <button aria-label="More" onClick={() => (l.item.unit === 'pc' ? bump(l, 1) : setAskQty({ item: l.item, line: l }))}>+</button>
              </div>
              <div class="meta">
                {l.care.map((c) => <span class={`pill ${c === 'hand_wash' || c === 'wet_wash_ok' ? 'silk' : ''}`}>{care.get(c)?.label}</span>)}
                {l.addons.map((a) => <span class="pill addon">{care.get(a.code)?.label} {rs(addonAmt(a, l.pcs, l.item.unit === 'kg' ? l.qty : 0))}</span>)}
                {l.damage && <span class="pill" style="color:var(--overdue)">Damage: {l.damage}</span>}
                {l.colour && <span class="pill">{l.colour}</span>}
                {l.stains && <span class="pill">Stain: {l.stains}</span>}
                <button class="link" onClick={() => setEditLine(l)}>Care · extras · notes</button>
              </div>
            </div>
          ))}
        </div>

        <div class="totals">
          <div class="wrap">
            <button class={`chip ${express ? 'on' : ''}`} aria-pressed={express} onClick={() => setExpress(!express)}>Express +50%</button>
            <button class={`chip ${urgent ? 'on' : ''}`} aria-pressed={urgent} onClick={() => setUrgent(!urgent)}>Urgent</button>
            {cat.care.filter((c) => c.kind === 'addon' && c.per === 'order').map((o) => {
              const sel = orderAddons.find((v) => v.code === o.code)
              return sel ? (
                <span class="chip on" style="padding-right:4px">
                  {o.label} {rs(addonAmt(sel, totalPcs, totalKg))}
                  <button class="mini" aria-label="Less" onClick={() => setOrderAddons(sel.qty > 1 ? orderAddons.map((v) => (v === sel ? { ...v, qty: v.qty - 1 } : v)) : orderAddons.filter((v) => v !== sel))}>−</button>
                  <span class="num">×{sel.qty}</span>
                  <button class="mini" aria-label="More" onClick={() => setOrderAddons(orderAddons.map((v) => (v === sel ? { ...v, qty: v.qty + 1 } : v)))}>+</button>
                </span>
              ) : <button class="chip" onClick={() => setOrderAddons([...orderAddons, { code: o.code, qty: 1, qty_mode: 'manual' }])}>+ {o.label} {rs(o.price_paise)}</button>
            })}
          </div>
          <div class="wrap" style="align-items:center">
            <span class="small" style="font-weight:700">Ready by</span>
            {DUE_PRESETS.map((p) => { const v = p.at(new Date()); return <button class={`chip ${v === due ? 'on' : ''}`} onClick={() => setDue(v)}>{p.label}</button> })}
            <input class="input" type="datetime-local" style="width:auto;min-height:44px;padding:0 8px" aria-label="Pick another date and time"
              onChange={(e) => e.currentTarget.value && setDue(new Date(e.currentTarget.value + ':00+05:30').toISOString())} />
          </div>
          <input class="input" placeholder="Order note (e.g. 3 bags, needed for a wedding)" value={notes} onInput={(e) => setNotes(e.currentTarget.value)} />
          <div class="row"><span class="muted">{totalPcs} pcs{totalKg ? ` · ${totalKg} kg` : ''}<br /><span class="small">Ready {istLabel(due)}</span></span><span class="grand num">{rs(total, true)}</span></div>
          {err && <p class="err" role="alert">{err}</p>}
          <button class="btn primary" disabled={busy || !cust || !lines.length} onClick={save}>
            {!cust ? 'Pick a customer' : !lines.length ? 'Add items' : busy ? 'Saving…' : `Save order · ${rs(total, true)}`}
          </button>
        </div>
      </aside>

      {pickVariants && (
        <Sheet title={pickVariants[0].name} onClose={() => setPickVariants(null)}>
          <div class="tiles">
            {pickVariants.map((v) => <button class="tile" onClick={() => addItem(v)}><b>{v.variant}</b><span class="num">{rs(price(v), true)}</span></button>)}
          </div>
        </Sheet>
      )}
      {askQty && <QtySheet item={askQty.item} line={askQty.line} onClose={() => setAskQty(null)} onDone={(qty, pcs) => {
        if (askQty.line) setLines(lines.map((l) => (l === askQty.line ? { ...l, qty, pcs } : l)))
        else { const p = prefsFor(askQty.item); setLines([...lines, { key: keySeq++, item: askQty.item, qty, pcs, care: p.care, addons: p.addons, colour: '', damage: '', stains: '', note: '' }]) }
        setAskQty(null)
      }} />}
      {editLine && <LineSheet line={editLine} care={cat.care} svc={svcCode(editLine.item)} amount={(a) => addonAmt(a, editLine.pcs, editLine.item.unit === 'kg' ? editLine.qty : 0)}
        onClose={() => setEditLine(null)} onSave={(n) => { setLines(lines.map((l) => (l.key === n.key ? n : l))); setEditLine(null) }} />}
      {newCust && <NewCustomerSheet seed={newCust} onClose={() => setNewCust(null)} onCreated={(c) => { setNewCust(null); chooseCustomer(c.id) }} />}
    </main>
  )
}

function CustomerSearch({ onPick, onNew, onCheckin }: { onPick: (id: number) => void; onNew: (seed: Partial<Customer>) => void; onCheckin: (c: Checkin) => void }) {
  const [q, setQ] = useState('')
  const [res, setRes] = useState<Customer[]>([])
  const [checkins, setCheckins] = useState<Checkin[]>([])
  const t = useRef<number>()
  useEffect(() => {
    const load = () => api<Checkin[]>('/checkins').then(setCheckins).catch(() => {})
    load(); const i = setInterval(load, 5000); return () => clearInterval(i)
  }, [])
  useEffect(() => {
    clearTimeout(t.current)
    if (q.trim().length < 2) return setRes([])
    t.current = setTimeout(() => api<Customer[]>(`/customers?q=${encodeURIComponent(q.trim())}`).then(setRes), 200) as any
  }, [q])
  const digits = q.replace(/\D/g, '')
  return (
    <div class="cust-search">
      {checkins.length > 0 && (
        <div class="wrap" style="margin-bottom:8px">
          {checkins.map((c) => <button class="chip on" onClick={() => onCheckin(c)}>From iPad: {c.name}</button>)}
        </div>
      )}
      <input class="input" autoFocus placeholder="Customer phone or name" inputMode="search" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Find customer" />
      {q.trim().length >= 2 && (
        <div class="results">
          {res.map((c) => (
            <button onClick={() => onPick(c.id)}>
              <span><b>{c.name}</b>{c.notes ? <span class="muted"> · {c.notes}</span> : null}</span>
              <span class="num muted" style="font-size:18px">{c.phone}</span>
            </button>
          ))}
          <button onClick={() => onNew(digits.length >= 10 ? { phone: digits } : { name: q.trim() })}><b style="color:var(--ujala)">+ New customer “{q.trim()}”</b></button>
        </div>
      )}
    </div>
  )
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: any }) {
  return (
    <div class="backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="row"><h2>{title}</h2><button class="btn quiet" onClick={onClose}>Close</button></div>
        {children}
      </div>
    </div>
  )
}

function QtySheet({ item, line, onClose, onDone }: { item: Item; line?: Line; onClose: () => void; onDone: (qty: number, pcs: number) => void }) {
  const [qty, setQty] = useState(line ? String(line.qty) : '')
  const [pcs, setPcs] = useState(line ? String(line.pcs) : '')
  const [focus, setFocus] = useState<'qty' | 'pcs'>('qty')
  const unit = item.unit === 'kg' ? 'kg' : item.unit === 'sqft' ? 'sq ft' : 'qty'
  const set = focus === 'qty' ? setQty : setPcs, val = focus === 'qty' ? qty : pcs
  const press = (k: string) => set(k === '⌫' ? val.slice(0, -1) : k === '.' && val.includes('.') ? val : (val + k).slice(0, 6))
  const q = parseFloat(qty), p = parseInt(pcs || '0')
  return (
    <Sheet title={`${item.name}${item.variant ? ' · ' + item.variant : ''}`} onClose={onClose}>
      <div class="row" style="gap:12px">
        <button class={`input num ${focus === 'qty' ? 'on' : ''}`} style={`font-size:32px;text-align:left;${focus === 'qty' ? 'border:2px solid var(--ujala)' : ''}`} onClick={() => setFocus('qty')}>{qty || '0'} <span class="small muted">{unit}</span></button>
        <button class="input num" style={`font-size:32px;text-align:left;${focus === 'pcs' ? 'border:2px solid var(--ujala)' : ''}`} onClick={() => setFocus('pcs')}>{pcs || '0'} <span class="small muted">pieces</span></button>
      </div>
      <div class="keypad">{['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => <button onClick={() => press(k)}>{k}</button>)}</div>
      <button class="btn primary" disabled={!(q > 0)} onClick={() => onDone(q, Math.max(1, p || 1))}>Add {q > 0 ? `${q} ${unit}` : ''}</button>
    </Sheet>
  )
}

function AddonRow({ title, care, value, onChange, amount }: { title: string; care: Care[]; value: AddonSel[]; onChange: (v: AddonSel[]) => void; amount: (a: AddonSel) => number }) {
  if (!care.length) return null
  return (
    <div class="field">
      <label>{title}</label>
      {care.map((o) => {
        const sel = value.find((v) => v.code === o.code)
        return (
          <div class="row" style="flex-wrap:wrap">
            <button class={`chip ${sel ? 'on' : ''}`} aria-pressed={!!sel} onClick={() => onChange(sel ? value.filter((v) => v !== sel) : [...value, { code: o.code, qty: 1, qty_mode: o.qty_mode }])}>
              {o.label} · {rs(o.price_paise)}
            </button>
            {sel && (
              <span class="wrap" style="align-items:center">
                <select class="input" style="width:auto;min-height:44px" value={sel.qty_mode} aria-label="Multiply by"
                  onChange={(e) => onChange(value.map((v) => (v === sel ? { ...v, qty_mode: e.currentTarget.value as any } : v)))}>
                  <option value="manual">× typed</option><option value="pcs">× pieces</option><option value="kg">× kg</option>
                </select>
                {sel.qty_mode === 'manual' && (
                  <span class="stepper">
                    <button onClick={() => onChange(value.map((v) => (v === sel ? { ...v, qty: Math.max(1, v.qty - 1) } : v)))}>−</button>
                    <span class="num">×{sel.qty}</span>
                    <button onClick={() => onChange(value.map((v) => (v === sel ? { ...v, qty: v.qty + 1 } : v)))}>+</button>
                  </span>
                )}
                <b class="num" style="font-size:20px">{rs(amount(sel))}</b>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function LineSheet({ line, care, svc, amount, onClose, onSave }: { line: Line; care: Care[]; svc: string; amount: (a: AddonSel) => number; onClose: () => void; onSave: (l: Line) => void }) {
  const [l, setL] = useState<Line>(line)
  const instr = care.filter((c) => c.kind === 'care')
  const addons = care.filter((c) => c.kind === 'addon' && c.per !== 'order' && (!c.services || c.services.split(',').includes(svc)))
  const toggle = (code: string) => setL({ ...l, care: l.care.includes(code) ? l.care.filter((c) => c !== code) : [...l.care, code] })
  return (
    <Sheet title={`${l.item.name}${l.item.variant ? ' · ' + l.item.variant : ''}`} onClose={onClose}>
      <div class="field"><label>How to handle it</label>
        <div class="wrap">{instr.map((c) => <button class={`chip ${l.care.includes(c.code) ? 'on' : ''} ${c.code === 'hand_wash' || c.code === 'wet_wash_ok' ? 'silk' : ''}`} aria-pressed={l.care.includes(c.code)} onClick={() => toggle(c.code)} title={c.hint}>{c.label}</button>)}</div>
      </div>
      <AddonRow title="Extras (charged)" care={addons} value={l.addons} onChange={(a) => setL({ ...l, addons: a })} amount={amount} />
      {l.item.unit === 'pc' && (
        <div class="field"><label>Pieces counted</label>
          <span class="stepper"><button onClick={() => setL({ ...l, pcs: Math.max(1, l.pcs - 1) })}>−</button><span class="num">{l.pcs}</span><button onClick={() => setL({ ...l, pcs: l.pcs + 1 })}>+</button></span>
        </div>
      )}
      <div class="field"><label for="dmg">Damage seen at the counter</label><input id="dmg" class="input" placeholder="e.g. small tear near collar, button missing" value={l.damage} onInput={(e) => setL({ ...l, damage: e.currentTarget.value })} /></div>
      <div class="row" style="gap:12px">
        <div class="field" style="flex:1"><label for="col">Colour</label><input id="col" class="input" value={l.colour} onInput={(e) => setL({ ...l, colour: e.currentTarget.value })} /></div>
        <div class="field" style="flex:1"><label for="stn">Stains</label><input id="stn" class="input" placeholder="e.g. oil, turmeric" value={l.stains} onInput={(e) => setL({ ...l, stains: e.currentTarget.value })} /></div>
      </div>
      <div class="field"><label for="nt">Note for the back room</label><input id="nt" class="input" value={l.note} onInput={(e) => setL({ ...l, note: e.currentTarget.value })} /></div>
      <button class="btn primary" onClick={() => onSave(l)}>Done</button>
    </Sheet>
  )
}

function NewCustomerSheet({ seed, onClose, onCreated }: { seed: Partial<Customer>; onClose: () => void; onCreated: (c: Customer) => void }) {
  const [f, setF] = useState({ name: seed.name ?? '', phone: seed.phone ?? '', address: seed.address ?? '', notes: '' })
  const [err, setErr] = useState('')
  return (
    <Sheet title="New customer" onClose={onClose}>
      <div class="field"><label for="cn">Name</label><input id="cn" class="input" value={f.name} onInput={(e) => setF({ ...f, name: e.currentTarget.value })} /></div>
      <div class="field"><label for="cp">Mobile</label><input id="cp" class="input num" inputMode="numeric" value={f.phone} onInput={(e) => setF({ ...f, phone: e.currentTarget.value })} /></div>
      <div class="field"><label for="ca">Address</label><textarea id="ca" class="input" value={f.address} onInput={(e) => setF({ ...f, address: e.currentTarget.value })} /></div>
      <div class="field"><label for="cno">Note (e.g. “always hard starch on shirts”)</label><input id="cno" class="input" value={f.notes} onInput={(e) => setF({ ...f, notes: e.currentTarget.value })} /></div>
      {err && <p class="err" role="alert">{err}</p>}
      <button class="btn primary" disabled={!f.name.trim()} onClick={async () => {
        try { onCreated(await api<Customer>('/customers', { body: f })) } catch (e: any) { setErr(e.message) }
      }}>Save customer</button>
    </Sheet>
  )
}
