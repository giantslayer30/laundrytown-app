import { useEffect, useState } from 'preact/hooks'
import { api, type Staff } from '../api'

type Person = Staff & { has_pin: number }

export function PinPad({ value, onChange, max = 6 }: { value: string; onChange: (v: string) => void; max?: number }) {
  const press = (k: string) => onChange(k === '⌫' ? value.slice(0, -1) : value.length < max ? value + k : value)
  return (
    <>
      <div class="dots" aria-label={`${value.length} digits entered`}>
        {Array.from({ length: Math.max(4, value.length) }, (_, i) => <i class={i < value.length ? 'f' : ''} />)}
      </div>
      <div class="pinpad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k) =>
          k ? <button type="button" onClick={() => press(k)} aria-label={k === '⌫' ? 'Delete' : k}>{k}</button> : <span />)}
      </div>
    </>
  )
}

export function Login({ onIn }: { onIn: (s: Staff) => void }) {
  const [people, setPeople] = useState<Person[]>([])
  const [who, setWho] = useState<Person | null>(null)
  const [pin, setPin] = useState('')
  const [setupCode, setSetupCode] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => { api<Person[]>('/staff').then(setPeople).catch((e) => setErr(e.message)) }, [])
  const firstTime = who && !who.has_pin

  async function go() {
    if (!who || pin.length < 4) return
    setBusy(true); setErr('')
    try {
      if (firstTime) await api('/setup', { body: { staffId: who.id, pin, setupCode } })
      onIn(await api<Staff>('/login', { body: { staffId: who.id, pin } }))
    } catch (e: any) { setErr(e.message); setPin('') } finally { setBusy(false) }
  }
  useEffect(() => { if (!firstTime && pin.length === 4) go() }, [pin])

  return (
    <main class="login">
      <div class="login-card">
        <h1>Laundry<br />Town</h1>
        <div class="people" role="group" aria-label="Who are you?">
          {people.map((p) => (
            <button class="person" aria-pressed={who?.id === p.id} onClick={() => { setWho(p); setPin(''); setErr('') }}>{p.name}</button>
          ))}
        </div>
        {who && (firstTime ? (
          who.role === 'owner' ? (
            <>
              <p>First time for {who.name}: enter the setup code, then choose a 4–6 digit PIN.</p>
              <input class="input" placeholder="Setup code" value={setupCode} onInput={(e) => setSetupCode(e.currentTarget.value)} />
              <PinPad value={pin} onChange={setPin} />
              <button class="btn primary" disabled={busy || pin.length < 4 || !setupCode} onClick={go}>Save PIN and sign in</button>
            </>
          ) : <p>{who.name} doesn't have a PIN yet. Ask Anvita or Rahul to set one.</p>
        ) : (
          <>
            <p class="muted">{who.name}, enter your PIN</p>
            <PinPad value={pin} onChange={setPin} />
            {pin.length > 4 && <button class="btn primary" disabled={busy} onClick={go}>Sign in</button>}
          </>
        ))}
        {err && <p class="err" role="alert">{err}</p>}
      </div>
    </main>
  )
}
