// Offline support and installation. The service worker (sw/sw.js) serves the
// app shell and the last API responses; this module registers it, tracks
// whether data on screen came from that saved copy, says when a newer build
// is ready to take over, and exposes the browser's install prompt where one
// exists.
import { create } from 'zustand'

interface PwaState {
  online: boolean
  servedOffline: boolean // the map's views are built from the saved copy (the banner says so)
  canInstall: boolean
  install: () => Promise<void>
  updateReady: boolean // a newer build is installed and waits for a reload (D-239)
  update: () => void
}

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallPrompt | null = null
let waiting: ServiceWorker | null = null

export const usePwa = create<PwaState>((set) => ({
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  servedOffline: false,
  canInstall: false,
  install: async () => {
    if (!deferred) return
    await deferred.prompt()
    await deferred.userChoice
    deferred = null
    set({ canInstall: false })
  },
  updateReady: false,
  // The waiting worker takes over, and the page reloads once it has (below).
  update: () => waiting?.postMessage('activate'),
}))

/**
 * Follows a registration for a newer worker that has installed and waits.
 * A first worker (no controller yet) is no update: it serves the page from
 * the next start on.
 */
export function watchUpdates(reg: ServiceWorkerRegistration, sw: ServiceWorkerContainer): void {
  const check = () => {
    if (!reg.waiting || !sw.controller) return
    waiting = reg.waiting
    usePwa.setState({ updateReady: true })
  }
  const follow = (w: ServiceWorker | null) => w?.addEventListener('statechange', check)
  follow(reg.installing)
  reg.addEventListener('updatefound', () => follow(reg.installing))
  check()
}

export function setupPwa(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('online', () => usePwa.setState({ online: true }))
  window.addEventListener('offline', () => usePwa.setState({ online: false }))
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // offer our own button instead of the mini-infobar
    deferred = e as InstallPrompt
    usePwa.setState({ canInstall: true })
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    usePwa.setState({ canInstall: false })
  })
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // Its install precaches the build, styles and icons: register it once
    // start-up has settled (load, then SW_DELAY_MS, then an idle moment), so
    // it never competes with the first visit's data and tiles (D-169).
    const sw = navigator.serviceWorker
    let checked = Date.now()
    const register = () => {
      sw.register('/sw.js')
        .then((reg) => {
          watchUpdates(reg, sw)
          // The browser looks for a new worker when the app starts; an app left
          // open (an installed one stays in the background for days) asks again
          // when it comes back into view, at most once an hour.
          document.addEventListener('visibilitychange', () => {
            if (document.hidden || Date.now() - checked < UPDATE_CHECK_MS) return
            checked = Date.now()
            reg.update().catch(() => {}) // offline: the next time
          })
        })
        .catch((e) => console.warn('service worker registration failed', e))
    }
    // A new worker took over (asked to here, or in another tab): its
    // activation deleted the build this page runs, so start the new one. Not
    // when a first worker claims a page that had none (a first visit, or a
    // forced reload): that page may still be here for a later update.
    let controller = sw.controller
    sw.addEventListener('controllerchange', () => {
      const replaced = !!controller
      controller = sw.controller
      if (replaced) window.location.reload()
    })
    const later = () =>
      setTimeout(() => {
        if ('requestIdleCallback' in window) window.requestIdleCallback(register, { timeout: SW_IDLE_TIMEOUT_MS })
        else register()
      }, SW_DELAY_MS)
    if (document.readyState === 'complete') later()
    else window.addEventListener('load', later, { once: true })
  }
}

const SW_DELAY_MS = 4000
const SW_IDLE_TIMEOUT_MS = 5000
const UPDATE_CHECK_MS = 3_600_000
