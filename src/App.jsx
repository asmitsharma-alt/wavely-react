import { useEffect } from 'react'
import Background from './components/Background.jsx'
import TitleBar from './components/TitleBar.jsx'
import Sidebar from './components/Sidebar.jsx'
import MainView from './components/MainView.jsx'
import NowPlaying from './components/NowPlaying.jsx'
import PlayerBar from './components/PlayerBar.jsx'
import MobileNav from './components/MobileNav.jsx'
import Overlays from './components/Overlays.jsx'

// The original Wavely runtime (public/engine.js) is ~5,300 lines of imperative
// DOM/canvas/audio code. It reads elements by id at parse time and registers
// ~100 inline onclick handlers that resolve against the global scope, so it must
// run as a CLASSIC (non-module) script AFTER the React shell is mounted. We
// inject it exactly once — the guard survives StrictMode's double-effect in dev.
function loadEngineOnce() {
  if (window.__wavelyEngineLoaded) return
  window.__wavelyEngineLoaded = true
  const s = document.createElement('script')
  s.src = '/engine.js'
  s.async = false // preserve execution order / synchronous-style init
  document.body.appendChild(s)
}

export default function App() {
  useEffect(() => {
    loadEngineOnce()
  }, [])

  return (
    <>
      <Background />
      <div id="app">
        <TitleBar />
        <Sidebar />
        <MainView />
        <NowPlaying />
        <PlayerBar />
        <MobileNav />
      </div>
      <Overlays />
    </>
  )
}
