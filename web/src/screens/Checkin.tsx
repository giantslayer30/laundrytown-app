import { useState } from 'preact/hooks'
import { api } from '../api'
import { PinPad } from './Login'

/** Customer-facing screen on the shop iPad. Shows nothing about other customers. Staff PIN to leave. */
export function Checkin({ onExit }: { onExit: () => void }) {
  const [f, setF] = useState({ name: '', phone: '', address: '' })
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState('')
  const [exiting, setExiting] = useState(false)
  const [pin, setPin] = useState('')

  async function submit(e: Event) {
    e.preventDefault(); setErr('')
    try { await api('/checkins', { body: f }); setSent(true); setF({ name: '', phone: '', address: '' }); setTimeout(() => setSent(false), 6000) }
    catch (e: any) { setErr(e.message) }
  }
  async function tryExit(v: string) {
    setPin(v)
    if (v.length === 4) {
      try { await api('/pin-check', { body: { pin: v } }); onExit() } catch (e: any) { setErr(e.message); setPin('') }
    }
  }

  if (exiting) return (
    <main class="kiosk"><div class="login-card">
      <h2>Staff PIN to leave check-in</h2>
      <PinPad value={pin} onChange={tryExit} />
      {err && <p class="err" role="alert">{err}</p>}
      <button class="btn" onClick={() => { setExiting(false); setPin(''); setErr('') }}>Back to check-in</button>
    </div></main>
  )

  return (
    <main class="kiosk">
      {sent ? (
        <div class="done">
          <h1>Thank you!</h1>
          <p>We've got your details. We'll have your bill ready in a moment.</p>
        </div>
      ) : (
        <form onSubmit={submit}>
          <h1>Welcome to<br />Laundry Town</h1>
          <p class="muted">Please fill in your details while we count your clothes.</p>
          <div class="field"><label for="n">Your name</label>
            <input id="n" class="input" required autocomplete="name" value={f.name} onInput={(e) => setF({ ...f, name: e.currentTarget.value })} /></div>
          <div class="field"><label for="p">Mobile number (WhatsApp)</label>
            <input id="p" class="input num" required inputMode="numeric" autocomplete="tel" maxLength={14} value={f.phone} onInput={(e) => setF({ ...f, phone: e.currentTarget.value })} /></div>
          <div class="field"><label for="a">Address <span class="muted">(only if you want pickup or delivery)</span></label>
            <textarea id="a" class="input" value={f.address} onInput={(e) => setF({ ...f, address: e.currentTarget.value })} /></div>
          {err && <p class="err" role="alert">{err}</p>}
          <button class="btn primary" type="submit">Send my details</button>
        </form>
      )}
      <button class="btn quiet" style="position:fixed;right:12px;bottom:12px" onClick={() => setExiting(true)}>Staff</button>
    </main>
  )
}
