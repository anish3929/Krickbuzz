import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import { reportError } from './monitoring.js'

createRoot(document.getElementById('root'), {
  onUncaughtError: reportError, onCaughtError: reportError, onRecoverableError: reportError
}).render(
  <StrictMode>
    <ErrorBoundary onError={reportError}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
