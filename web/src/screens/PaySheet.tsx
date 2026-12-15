import { useState } from 'preact/hooks'
import { api, rs } from '../api'

const MODES = [
  ['gpay', 'GPay'], ['vyapaar', 'HDFC Vyapaar'], ['cash', 'Cash'], ['card', 'Card'], ['phonepe', 'PhonePe'], ['paytm', 'Paytm'],
] as const
/** Likely cash handed over for a bill: next ₹10, ₹50, ₹100, ₹500, ₹1000, ₹2000 above it (paise in/out). */
function likelyNotes(amt: number) {
  const steps = [1000, 5000, 10000, 50000, 100000, 200000]
  const out = [...new Set(steps.map((s) => Math.ceil(amt / s) * s))].filter((v) => v > amt)
  return out.slice(0, 4)
}

/** Take a payment. Cash shows "give back" change; "Keep the change" records the extra separately from the bill. */
export function PaySheet({ code, due, onClose, onPaid }: { code: string; due: number; onClose: () => void; onPaid: () => void }) {
  const [mode, setMode] = useState<string>('gpay')
  const [amount, setAmount] = useState(String(due / 100))
  const [tendered, setTendered] = useState<number | null>(null)
  const [typedNote, setTypedNote] = useState('')
  const [keepChange, setKeepChange] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const amt = Math.round(parseFloat(amount || '0') * 100)
  const handed = tendered ?? (typedNote ? Math.round(parseFloat(typedNote) * 100) : null)
  const over = handed != null ? handed - amt : 0
  const isCash = mode === 'cash'
  const changeBack = isCash && handed != null && over > 0 && !keepChange ? over : 0
  const extra = handed != null && over > 0 && keepChange ? over : 0

  async function pay() {
    setBusy(true); setErr('')
    try {
      await api(`/orders/${code}/payments`, { body: { mode, amount_paise: amt, tendered_paise: isCash ? handed : null, extra_paise: extra } })
      onPaid()
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }

  return (
    <div class="backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Take payment">
        <div class="row"><h2>Take payment · {code}</h2><button class="btn quiet" onClick={onClose}>Close</button></div>

        <div class="wrap" role="group" aria-label="Paid by">
          {MODES.map(([k, l]) => <button class={`chip ${mode === k ? 'on' : ''}`} aria-pressed={mode === k} onClick={() => { setMode(k); setTendered(null); setTypedNote(''); setKeepChange(false) }}>{l}</button>)}
        </div>

        <div class="field">
          <label for="amt">Amount for this bill <span class="muted" style="font-weight:400">(due {rs(due, true)})</span></label>
          <input id="amt" class="input num" style="font-size:32px" inputMode="decimal" value={amount} onInput={(e) => setAmount(e.currentTarget.value)} />
          {amt > 0 && amt < due && <span class="muted">Part payment. {rs(due - amt, true)} will stay due.</span>}
        </div>

        {isCash && (
          <div class="field">
            <label>Cash handed over</label>
            <div class="notes">
              <button class={`btn ${tendered === amt ? 'primary' : ''}`} onClick={() => { setTendered(amt); setTypedNote('') }}>Exact</button>
              {likelyNotes(amt).slice(0, 3).map((n) => (
                <button class={`btn num ${tendered === n ? 'primary' : ''}`} style="font-size:22px" onClick={() => { setTendered(n); setTypedNote('') }}>{rs(n)}</button>
              ))}
            </div>
            <input class="input num" style="font-size:22px" inputMode="decimal" placeholder="Or type the amount given" value={typedNote}
              onInput={(e) => { setTypedNote(e.currentTarget.value); setTendered(null) }} />
          </div>
        )}

        {isCash && handed != null && over < 0 && <p class="err">That's {rs(-over, true)} short of {rs(amt, true)}.</p>}

        {isCash && handed != null && over > 0 && (
          <>
            {!keepChange && <div class="giveback" aria-live="polite"><div>Give back</div><div class="num">{rs(over, true)}</div></div>}
            <button class={`chip ${keepChange ? 'on' : ''}`} aria-pressed={keepChange} onClick={() => setKeepChange(!keepChange)}>
              Customer says keep the change ({rs(over, true)} extra)
            </button>
          </>
        )}
        {!isCash && (
          <div class="field">
            <label for="xtra">Paid more than the bill? <span class="muted" style="font-weight:400">Type what they actually sent</span></label>
            <input id="xtra" class="input num" inputMode="decimal" placeholder={String(amt / 100)} value={typedNote} onInput={(e) => { setTypedNote(e.currentTarget.value); setKeepChange(true) }} />
            {extra > 0 && <span class="muted">{rs(extra, true)} will be recorded as extra.</span>}
          </div>
        )}

        {err && <p class="err" role="alert">{err}</p>}
        <button class="btn primary" disabled={busy || amt <= 0 || (isCash && handed != null && over < 0)} onClick={pay}>
          {busy ? 'Saving…' : `Take ${rs(amt, true)}${extra ? ` + ${rs(extra, true)} extra` : ''}`}
        </button>
      </div>
    </div>
  )
}
