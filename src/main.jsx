import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './styles/app.css'

// NOTE: StrictMode double-invokes effects in dev. The engine loader in App.jsx
// is guarded to run exactly once, so StrictMode is safe here.
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
