import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import '@fontsource/atkinson-hyperlegible/400.css'
import '@fontsource/atkinson-hyperlegible/700.css'
import '@fontsource/barlow-condensed/600.css'
import '@fontsource/barlow-condensed/700.css'
import './app.css'
import { api, type Staff } from './api'
import { Login } from './screens/Login'
import { Counter } from './screens/Counter'
import { Checkin } from './screens/Checkin'
import { Orders } from './screens/Orders'

type View = 'counter' | 'orders' | 'checkin'

function App() {
  const [me, setMe] = useState<Staff | null | undefined>(undefined)
  const [view, setView] = useState<View>(() => (localStorage.getItem('lt-view') as View) || 'counter')

  useEffect(() => { api<Staff>('/me').then(setMe).catch(() => setMe(null)) }, [])
  useEffect(() => { try { localStorage.setItem('lt-view', view) } catch {} }, [view])

  if (me === undefined) return null
  if (!me) return <Login onIn={setMe} />
  if (view === 'checkin') return <Checkin onExit={() => setView('counter')} />

  return (
    <div class="shell">
      <header class="topbar">
        <span class="brand">Laundry Town</span>
        <nav class="nav" aria-label="Main">
          <button aria-current={view === 'counter' ? 'page' : undefined} onClick={() => setView('counter')}>New order</button>
          <button aria-current={view === 'orders' ? 'page' : undefined} onClick={() => setView('orders')}>Orders</button>
          <button onClick={() => setView('checkin')}>Customer check-in</button>
        </nav>
        <span class="spacer" />
        <span class="who">{me.name}</span>
        <button class="btn quiet" onClick={async () => { await api('/logout', { method: 'POST' }); setMe(null) }}>Sign out</button>
      </header>
      {view === 'orders' ? <Orders me={me} /> : <Counter me={me} />}
    </div>
  )
}

render(<App />, document.getElementById('app')!)
