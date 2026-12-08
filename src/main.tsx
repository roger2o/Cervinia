import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { startUpdateWatcher } from './utils/appUpdate'

// The page registers the service worker and decides when an update may reload it (never mid-recording)
if (import.meta.env.PROD) startUpdateWatcher()

// CARTO tiles were replaced by OpenTopoMap; free the space their old cache used
if ('caches' in window) caches.delete('ski-carto-tiles').catch(() => {})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
