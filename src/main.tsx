import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App.tsx'
import { AppErrorBoundary, DeviceDataGate } from './components/ErrorBoundary'
import { requestPersistentStorage } from './features/settings/data/backupReminder'
import { appUpdater, watchForUpdates } from './app/appUpdate'
import { UpdateBanner } from './app/UpdateBanner'
import { watchPageInput } from './app/dirtyState'
import { BootSplashReady } from './app/BootSplash'

// Service worker: a new version reloads the page at once, or waits for "Muat ulang" while a reload would lose work
// (an open dialog, or anything entered on the current page).
watchPageInput()
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh: () => appUpdater.needRefresh(() => updateSW()),
  onNeedReload: () => appUpdater.needReload(),
  onRegisteredSW: (_url, registration) => {
    if (registration) watchForUpdates(registration)
  },
})

// Mode Demo keeps everything in this browser, Mode Online keeps a copy of the data for offline use (SPEC 7.35): ask the
// browser not to evict it when storage runs low.
void requestPersistentStorage()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <DeviceDataGate>
        <App />
      </DeviceDataGate>
    </AppErrorBoundary>
    <UpdateBanner />
    {/* takes the "EG Kost" boot splash of index.html away once the app shows something (SPEC 7.10) */}
    <BootSplashReady />
  </StrictMode>,
)
