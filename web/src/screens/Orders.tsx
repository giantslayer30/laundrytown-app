import { useEffect, useMemo, useState } from 'preact/hooks'
import { api, rs, istLabel, type Staff } from '../api'
import { PaySheet } from './PaySheet'
import { Sheet } from './Counter'
import { FabkleanSheet } from './FabkleanSheet'

type Order = { id: number; code: string; customer_name: string; phone: string | null; customer_address: string | null; status: string; urgent: number; express: number
  tags: string; notes: string; due_at: string | null; pcs: number; total_paise: number; paid_paise: number; legacy: number
  items: { label: string; service: string; qty: number; pcs: number; unit: string }[] }

const LANES = [
  ['wash', 'Wash', ['LL', 'PG']], ['dry', 'Dry clean', ['DC']], ['iron', 'Steam iron', ['SI']], ['home', 'Home care', ['HC']],
  ['hotel', 'Hotels', ['HB']], ['other', 'Shoes, bags, repair', ['SC', 'BC', 'R']],
] as const
/** How each kind of work is sorted before washing. A wash order can be in both loads. */
const SORTING = [
  ['LL', 'Which loads?', [['lights', 'Whites & lights'], ['darks', 'Darks']]],
  ['DC', 'How to clean it?', [['separate', 'Wash separately'], ['handwash', 'Hand wash']]],
] as const
const SORT_LABEL: Record<string, string> = { lights: 'Whites & lights', darks: 'Darks', separate: 'Wash separately', handwash: 'Hand wash' }
const NEXT: Record<string, [string, string]> = {
  pickup: ['received', 'Arrived at the shop'], received: ['in_process', 'Start work'], in_process: ['ready', 'Mark ready'], ready: ['delivered', 'Hand over'],
}
const BACK: Record<string, [string, string]> = { in_process: ['received', 'Not started yet'], ready: ['in_process', 'Not ready yet'] }

const tagsOf = (o: Order) => o.tags.split(',').filter(Boolean)
const servicesOf = (o: Order) => new Set(o.items.flatMap((i) => i.service.split('+')))
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10)

function whenOf(o: Order) {
  if (o.status === 'ready') return 'ready'
  if (!o.due_at) return 'later'
  const now = new Date(), due = new Date(o.due_at)
  if (due < now) return 'late'
  if (istDay(due) === istDay(now)) return 'today'
  return istDay(due) === istDay(new Date(now.getTime() + 864e5)) ? 'tomorrow' : 'later'
}
const GROUPS = [['late', 'Late'], ['today', 'Due today'], ['tomorrow', 'Due tomorrow'], ['later', 'Later'], ['ready', 'Ready, waiting for the customer']] as const

export function Orders({ me }: { me: Staff }) {
  const [orders, setOrders] = useState<Order[] | null>(null)
  const [lane, setLane] = useState('')
  const [load, setLoad] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [err, setErr] = useState('')

  const refresh = () => api<Order[]>('/board').then((r) => { setOrders(r); setErr('') }).catch((e) => setErr(e.message))
  useEffect(() => {
    refresh()
    const t = setInterval(() => { if (!document.hidden) refresh() }, 60_000)
    return () => clearInterval(t)
  }, [])

  const inLane = (o: Order, k: string) => {
    const codes = LANES.find(([id]) => id === k)?.[2] as readonly string[] | undefined
    return !codes || [...servicesOf(o)].some((s) => codes.includes(s))
  }
  const shown = useMemo(() => (orders ?? []).filter((o) => {
    const s = q.trim().toLowerCase()
    if (s) return o.code.toLowerCase().includes(s) || o.customer_name.toLowerCase().includes(s) || (o.phone ?? '').includes(s)
    if (!inLane(o, lane)) return false
    if (!load || lane !== 'wash') return true
    const t = tagsOf(o)
    return load === 'unsorted' ? !t.includes('lights') && !t.includes('darks') : t.includes(load)
  }), [orders, lane, load, q])
  const current = orders?.find((o) => o.code === open)

  return (
    <main class="orders">
      <div class="head">
        <input class="input" type="search" placeholder="Find by order number, name or phone" aria-label="Find an order" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
        {me.role === 'owner' && <button class="btn" onClick={() => setImporting(true)}>Load Fabklean sheet</button>}
      </div>
      <div class="svc-tabs" role="group" aria-label="Kind of work">
        <button aria-pressed={!lane} onClick={() => setLane('')}>All {orders?.length ?? ''}</button>
        {LANES.map(([k, l]) => <button aria-pressed={lane === k} onClick={() => setLane(k)}>{l} {orders?.filter((o) => inLane(o, k)).length ?? ''}</button>)}
      </div>
      {lane === 'wash' && (
        <div class="wrap" role="group" aria-label="Load">
          {[['', 'All loads'], ['lights', 'Whites & lights'], ['darks', 'Darks'], ['unsorted', 'Not sorted yet']].map(([k, l]) =>
            <button class={`chip ${load === k ? 'on' : ''}`} aria-pressed={load === k} onClick={() => setLoad(k)}>{l}</button>)}
        </div>
      )}
      {err && <p class="err" role="alert">{err}</p>}
      <div class="order-scroll">
        {orders && !shown.length && <p class="empty muted">{orders.length ? 'No orders match.' : 'No orders in the shop right now.'}</p>}
        {GROUPS.map(([k, title]) => {
          const list = shown.filter((o) => whenOf(o) === k)
          return !!list.length && (
            <section aria-label={title}>
              <h2 class={`when ${k}`}>{title} · {list.length}</h2>
              <div class="order-cards">
                {list.map((o) => (
                  <button class="order-card" onClick={() => setOpen(o.code)}>
                    <span class="row"><span class="code">{o.code}</span><span class="num" style="font-size:20px">{o.pcs} pcs</span></span>
                    <span class="cust">{o.customer_name}</span>
                    <span class="muted small">{[...new Set(o.items.map((i) => i.label))].join(', ')}</span>
                    {o.due_at && <span class="small">{istLabel(o.due_at)}</span>}
                    <span class="foot">
                      {!!o.urgent && <span class="pill" style="color:var(--overdue)">Urgent</span>}
                      {o.status === 'in_process' && <span class="pill working">In work</span>}
                      {o.status === 'pickup' && <span class="pill">To pick up</span>}
                      {tagsOf(o).filter((t) => SORT_LABEL[t]).map((t) => <span class={`pill ${t}`}>{SORT_LABEL[t]}</span>)}
                      {o.notes && <span class="pill">Has a note</span>}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )
        })}
      </div>
      {current && <OrderSheet o={current} onClose={() => setOpen(null)} onChanged={refresh} />}
      {importing && <FabkleanSheet onClose={() => setImporting(false)} onDone={refresh} />}
    </main>
  )
}

function OrderSheet({ o, onClose, onChanged }: { o: Order; onClose: () => void; onChanged: () => Promise<void> }) {
  const [paying, setPaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const due = Math.max(0, o.total_paise - o.paid_paise)
  const tags = tagsOf(o), services = servicesOf(o)

  async function change(body: object, close = false) {
    setBusy(true); setErr('')
    try { await api(`/orders/${o.code}`, { method: 'PATCH', body }); await onChanged(); if (close) onClose() }
    catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  const toggle = (t: string) => change({ tags: (tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]).join(',') })

  if (paying) return <PaySheet code={o.code} due={due} onClose={() => setPaying(false)} onPaid={() => { setPaying(false); onChanged() }} />
  const next = NEXT[o.status], back = BACK[o.status]
  return (
    <Sheet title={`${o.code} · ${o.customer_name}`} onClose={onClose}>
      <div>
        <div><b>{o.pcs} pcs</b>{o.due_at ? ` · due ${istLabel(o.due_at)}` : ''}</div>
        {o.items.map((i) => <div>{i.label}{o.legacy ? '' : ` × ${i.qty}${i.unit === 'kg' ? ' kg' : ''}`}</div>)}
        {!!o.legacy && <div class="muted small">From Fabklean. The item list is only there.</div>}
        {o.phone && <div><a href={`tel:+91${o.phone}`}>{o.phone}</a></div>}
        {o.customer_address && <div class="muted">{o.customer_address}</div>}
      </div>
      {o.notes && <div style="background:var(--manila);border-radius:var(--radius-control);padding:12px 16px">{o.notes}</div>}

      {o.status !== 'ready' && SORTING.filter(([code]) => services.has(code)).map(([, title, options]) => (
        <div class="field" role="group" aria-label={title}>
          <b>{title}</b>
          <div class="big-choice">
            {options.map(([t, l]) => <button class={t} disabled={busy} aria-pressed={tags.includes(t)} onClick={() => toggle(t)}>{l}</button>)}
          </div>
        </div>
      ))}

      <div class="row"><span class="muted">{o.paid_paise ? `Bill ${rs(o.total_paise, true)}, paid ${rs(o.paid_paise, true)}` : `Bill ${rs(o.total_paise, true)}`}</span>
        <b style={due ? 'color:var(--overdue)' : 'color:var(--ready)'}>{due ? `${rs(due, true)} to collect` : 'Paid'}</b></div>
      {err && <p class="err" role="alert">{err}</p>}
      {due > 0 && <button class="btn" disabled={busy} onClick={() => setPaying(true)}>Take payment</button>}
      {next && <button class="btn primary stage" disabled={busy} onClick={() => change({ status: next[0] }, next[0] === 'delivered')}>
        {next[1]}{next[0] === 'delivered' && due ? `, ${rs(due, true)} still unpaid` : ''}</button>}
      {back && <button class="btn quiet" disabled={busy} onClick={() => change({ status: back[0] })}>{back[1]}</button>}
    </Sheet>
  )
}
