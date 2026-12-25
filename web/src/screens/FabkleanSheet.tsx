import { useState } from 'preact/hooks'
import { api } from '../api'
import { Sheet } from './Counter'

type Preview = { added: number; refreshed: number; untouched: string[]; missing: { code: string; name: string }[]; skipped: string[] }

function parseCsv(text: string) {
  const rows: string[][] = [[]]
  let cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') cell += ch
      else if (text[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === ',') { rows[rows.length - 1].push(cell); cell = '' }
    else if (ch === '\n') { rows[rows.length - 1].push(cell.replace(/\r$/, '')); cell = ''; rows.push([]) }
    else cell += ch
  }
  rows[rows.length - 1].push(cell)
  return rows.filter((r) => r.some((c) => c.trim()))
}

export function readFabklean(text: string) {
  const [head = [], ...body] = parseCsv(text.replace(/^\uFEFF/, ''))
  const col = new Map(head.map((h, i) => [h.trim().toLowerCase(), i]))
  const need = ['order date', 'order id', 'customer name', 'total', 'paid amount', 'actual delivery', 'services']
  const absent = need.filter((n) => !col.has(n))
  if (absent.length) throw new Error(`This doesn't look like Fabklean's orders sheet. Missing: ${absent.join(', ')}.`)
  return body.map((r) => {
    const v = (n: string) => r[col.get(n) ?? -1] ?? ''
    return {
      code: v('order id'), placed: v('order date'), due: v('actual delivery'), fid: v('customer id'), name: v('customer name'), phone: v('customer phonenumber'),
      address: v('address'), notes: v('notes'), services: v('services').split(',').map((s) => s.trim()).filter(Boolean), pcs: v('pics count'),
      subtotal: v('sub total') || v('total'), discount: v('discount total'), total: v('total'), paid: v('paid amount'),
    }
  })
}

export function FabkleanSheet({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [rows, setRows] = useState<ReturnType<typeof readFabklean>>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [closeMissing, setCloseMissing] = useState(false)
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function pick(file?: File) {
    if (!file) return
    setErr(''); setPreview(null); setCloseMissing(false); setBusy(true)
    try {
      const r = readFabklean(await file.text())
      setPreview(await api<Preview>('/import/fabklean', { body: { rows: r, dry: true } })); setRows(r)
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  async function save() {
    setBusy(true); setErr('')
    try {
      await api('/import/fabklean', { body: { rows, dry: false, close: closeMissing ? preview!.missing.map((m) => m.code) : [] } })
      await onDone(); setDone(true)
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }

  const n = (k: number) => `${k} order${k === 1 ? '' : 's'}`
  if (done) return (
    <Sheet title="Orders loaded" onClose={onClose}>
      <p>{n(preview!.added)} added and {preview!.refreshed} updated.</p>
      <button class="btn primary" onClick={onClose}>See the orders</button>
    </Sheet>
  )
  return (
    <Sheet title="Load Fabklean sheet" onClose={onClose}>
      <p style="margin:0">Export the pending orders from Fabklean as a CSV and choose it here. You'll see what changes before anything is saved.</p>
      <input class="input" style="padding:14px 16px" type="file" accept=".csv,text/csv" aria-label="Fabklean CSV file" disabled={busy} onChange={(e) => pick(e.currentTarget.files?.[0])} />
      {preview && (
        <div class="field">
          <div><b>{n(preview.added)}</b> will be added.</div>
          {!!preview.refreshed && <div><b>{n(preview.refreshed)}</b> already here will get Fabklean's latest dates and amounts. Their stage and sorting stay.</div>}
          {!!preview.untouched.length && <div class="muted">Left alone, already finished or made in this app: {preview.untouched.join(', ')}</div>}
          {!!preview.skipped.length && <div class="err">Can't read {n(preview.skipped.length)}: {preview.skipped.join(', ')}</div>}
          {!!preview.missing.length && (
            <label style="display:flex;gap:12px;font-weight:400;align-items:flex-start;padding:10px 0">
              <input type="checkbox" style="width:24px;height:24px;flex:none" checked={closeMissing} onChange={(e) => setCloseMissing(e.currentTarget.checked)} />
              <span><b>{n(preview.missing.length)}</b> loaded earlier {preview.missing.length === 1 ? "isn't" : "aren't"} in this sheet. Mark as handed over and paid:{' '}
                {preview.missing.map((m) => `${m.code} ${m.name}`).join(', ')}</span>
            </label>
          )}
        </div>
      )}
      {err && <p class="err" role="alert">{err}</p>}
      {preview && <button class="btn primary" disabled={busy || !(preview.added + preview.refreshed)} onClick={save}>{busy ? 'Loading…' : 'Load orders'}</button>}
    </Sheet>
  )
}
