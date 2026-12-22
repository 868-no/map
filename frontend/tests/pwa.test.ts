import { describe, expect, it, vi } from 'vitest'
import { setupPwa, usePwa, watchUpdates } from '../src/pwa'

describe('offline and installation', () => {
  it("follows the browser's connection and offers its install prompt once", async () => {
    setupPwa()
    window.dispatchEvent(new Event('offline'))
    expect(usePwa.getState().online).toBe(false)
    window.dispatchEvent(new Event('online'))
    expect(usePwa.getState().online).toBe(true)

    const prompt = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: vi.fn(async () => {}), userChoice: Promise.resolve({ outcome: 'accepted' }) })
    window.dispatchEvent(prompt)
    expect(prompt.defaultPrevented).toBe(true) // our own button instead of the browser's bar
    expect(usePwa.getState().canInstall).toBe(true)
    await usePwa.getState().install()
    expect(prompt.prompt).toHaveBeenCalledTimes(1)
    expect(usePwa.getState().canInstall).toBe(false)
    await usePwa.getState().install() // the prompt is used up
    expect(prompt.prompt).toHaveBeenCalledTimes(1)
  })

  // D-239: a newer build waits until the viewer reloads; a first worker is no update.
  it('offers a reload once a newer worker has installed and waits, and tells it to take over', () => {
    const as = <T>(v: unknown) => v as T
    const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() })
    const registration = (waiting: unknown) => Object.assign(new EventTarget(), { installing: null as unknown, waiting })

    // First install: nothing controls the page yet.
    watchUpdates(as<ServiceWorkerRegistration>(registration(worker)), as<ServiceWorkerContainer>({ controller: null }))
    expect(usePwa.getState().updateReady).toBe(false)

    const reg = registration(null)
    watchUpdates(as<ServiceWorkerRegistration>(reg), as<ServiceWorkerContainer>({ controller: {} }))
    expect(usePwa.getState().updateReady).toBe(false)
    reg.installing = worker
    reg.dispatchEvent(new Event('updatefound'))
    expect(usePwa.getState().updateReady).toBe(false) // still installing
    reg.installing = null
    reg.waiting = worker
    worker.dispatchEvent(new Event('statechange'))
    expect(usePwa.getState().updateReady).toBe(true)
    usePwa.getState().update()
    expect(worker.postMessage).toHaveBeenCalledWith('activate')
  })
})
