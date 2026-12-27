import { describe, expect, it, vi } from 'vitest'
import { config, http, router } from '../../../src'
import { createFakeServer, createTestScope, redirect } from '../../../src/testing'
import { boot, makePage } from '../helpers'
import { flush, origin, scope, start, visit, within } from './setup'

const unhandled: unknown[] = []
window.addEventListener('unhandledrejection', (event) => unhandled.push(event.reason))

describe('concurrency and cancellation', () => {
  it('lets a newer visit cancel a slower one, so only the last page renders', async () => {
    const server = createFakeServer({ 'GET /a': { component: 'A' }, 'GET /b': { component: 'B' } }, { delay: 50 })
    const { swaps } = start(server)
    const first = visit('/a')
    const second = visit('/b')
    const [a, b] = await Promise.all([first, second])
    expect(a.cancelled).toBe(true)
    expect(b.success?.component).toBe('B')
    expect(swaps.map((page) => page.component)).not.toContain('A')
  })

  it('ends 100 rapid visits on the last one without unhandled rejections', async () => {
    unhandled.length = 0
    const server = createFakeServer(
      { 'GET /n/:n': ({ params }) => ({ component: 'N', props: { n: params.n } }) },
      { delay: 5 },
    )
    const { swaps } = start(server)
    const visits = Array.from({ length: 100 }, (_, i) => visit(`/n/${i}`))
    await within(Promise.all(visits), 3000, '100 visits')
    expect(swaps.at(-1)?.props.n).toBe('99')
    expect(unhandled).toEqual([])
  })

  it('runs async reloads alongside a sync visit', async () => {
    const server = createFakeServer(
      { 'GET /p': { component: 'P', props: { a: 1, b: 2 } }, 'GET /q': { component: 'Q' } },
      { delay: 20 },
    )
    const { swaps } = start(server, { component: 'P', url: '/p' })
    const reload = new Promise<void>((resolve) =>
      router.reload({ only: ['a'], async: true, onFinish: () => resolve() }),
    )
    const go = visit('/q')
    await within(Promise.all([reload, go]), 1500, 'reload + visit')
    expect(swaps.at(-1)?.component).toBe('Q')
  })

  it('serves a prefetched page without a second request', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P' } })
    start(server)
    await new Promise<void>((resolve) => router.prefetch('/p', { onPrefetched: () => resolve() }, { cacheFor: '1m' }))
    await visit('/p')
    expect(server.requests.filter((r) => r.path === '/p')).toHaveLength(1)
  })

  it('cancels a delayed request when the scope is disposed, without errors or swaps', async () => {
    unhandled.length = 0
    const server = createFakeServer({ 'GET /slow': { component: 'Slow' } }, { delay: 100 })
    const { swaps } = start(server)
    await flush()
    const before = swaps.length
    router.visit('/slow')
    await flush(10)
    scope!.dispose()
    await flush(200)
    expect(swaps.length).toBe(before)
    expect(unhandled).toEqual([])
  })

  it('does not let a handler that resolves after disposal reach the next scope', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const server = createFakeServer({
      'GET /held': async () => {
        await gate
        return { component: 'Held' }
      },
    })
    start(server)
    router.visit('/held')
    await flush()
    scope!.dispose()

    const next = createFakeServer({ 'GET /x': { component: 'X' } })
    const { swaps } = start(next, { component: 'Fresh', url: '/fresh' })
    release()
    await flush(50)
    expect(swaps.map((p) => p.component)).not.toContain('Held')
    expect(scope!.history.url).toBe(`${origin}/fresh`)
  })

  it('stops polls when the scope is disposed', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P' } })
    start(server, { component: 'P', url: '/p' })
    router.poll(20)
    await flush(70)
    const count = server.requests.length
    expect(count).toBeGreaterThan(0)
    scope!.dispose()
    await flush(100)
    expect(server.requests.length).toBe(count)
  })

  it('does not reuse a prefetch cache entry from a previous scope', async () => {
    const first = createFakeServer({ 'GET /p': { component: 'P', props: { from: 'first' } } })
    start(first)
    await new Promise<void>((resolve) => router.prefetch('/p', { onPrefetched: () => resolve() }, { cacheFor: '1m' }))
    scope!.dispose()

    const second = createFakeServer({ 'GET /p': { component: 'P', props: { from: 'second' } } })
    const { swaps } = start(second)
    await visit('/p')
    expect(swaps.at(-1)?.props.from).toBe('second')
  })
})

describe('history', () => {
  const routes = () =>
    createFakeServer({
      'GET /one': { component: 'One' },
      'GET /two': { component: 'Two' },
      'GET /three': { component: 'Three' },
    })

  it('goes back and forward through the memory history without requests', async () => {
    const server = routes()
    const { swaps } = start(server, { component: 'Start', url: '/start' })
    await visit('/one')
    await visit('/two')
    const requests = server.requests.length
    scope!.history.back()
    await vi.waitFor(() => expect(swaps.at(-1)?.component).toBe('One'))
    scope!.history.forward()
    await vi.waitFor(() => expect(swaps.at(-1)?.component).toBe('Two'))
    expect(server.requests.length).toBe(requests)
  })

  it('drops forward entries after navigating from a back position', async () => {
    const server = routes()
    start(server, { component: 'Start', url: '/start' })
    await visit('/one')
    await visit('/two')
    scope!.history.back()
    await vi.waitFor(() => expect(scope!.history.url).toBe(`${origin}/one`))
    await visit('/three')
    expect(scope!.history.length).toBe(3)
  })

  it('restores remembered state on back', async () => {
    const server = routes()
    const { swaps } = start(server, { component: 'Start', url: '/start' })
    await flush()
    router.remember({ draft: 'hello' }, 'form')
    await visit('/one')
    scope!.history.back()
    await vi.waitFor(() => expect(swaps.at(-1)?.component).toBe('Start'))
    expect(router.restore('form')).toEqual({ draft: 'hello' })
  })

  it('replaces the current entry with preserveUrl and replace visits', async () => {
    const server = routes()
    start(server, { component: 'Start', url: '/start' })
    await visit('/one', { replace: true })
    expect(scope!.history.length).toBe(1)
    expect(scope!.history.url).toBe(`${origin}/one`)
  })

  it('works with encrypted history', async () => {
    const server = createFakeServer({
      'GET /secret': { component: 'Secret', encryptHistory: true, props: { ssn: '123' } },
    })
    const { swaps } = start(server, { component: 'Start', url: '/start' })
    await visit('/secret')
    await visit('/secret', { preserveState: false })
    scope!.history.back()
    await within(
      vi.waitFor(() => expect(swaps.at(-1)?.props.ssn).toBe('123')),
      2000,
      'decrypting history',
    )
    expect(JSON.stringify(scope!.history.state)).not.toContain('123')
  })

  it('handles clearHistory without touching real session storage', async () => {
    const realKeys = Object.keys(window.sessionStorage)
    const server = createFakeServer({
      'GET /secret': { component: 'Secret', encryptHistory: true },
      'GET /logout': { component: 'Login', clearHistory: true },
    })
    start(server)
    await visit('/secret')
    await visit('/logout')
    expect(Object.keys(window.sessionStorage)).toEqual(realKeys)
  })

  it('never touches the real browser history, location or session storage', async () => {
    const length = window.history.length
    const href = window.location.href
    const storage = JSON.stringify(window.sessionStorage)
    const server = routes()
    start(server)
    for (let i = 0; i < 20; i++) {
      await visit(i % 2 ? '/one' : '/two')
    }
    router.remember({ a: 1 })
    expect(window.history.length).toBe(length)
    expect(window.location.href).toBe(href)
    expect(JSON.stringify(window.sessionStorage)).toBe(storage)
  })

  it('starts a scope on a URL with a query string and hash', async () => {
    const server = routes()
    start(server, { url: '/start?x=1#section' })
    expect(scope!.history.url).toBe(`${origin}/start?x=1#section`)
  })

  it('resolves relative visits against the in-memory URL, not the real one', async () => {
    const server = createFakeServer({ 'GET /users/edit': { component: 'Edit' } })
    const { swaps } = start(server, { component: 'Users', url: '/users/' })
    await visit('edit')
    expect(swaps.at(-1)?.component).toBe('Edit')
  })
})

describe('scope lifecycle', () => {
  it('throws when two scopes are active', () => {
    start(createFakeServer())
    expect(() => createTestScope()).toThrow(/already active/)
  })

  it('can be disposed twice', () => {
    start(createFakeServer())
    scope!.dispose()
    expect(() => scope!.dispose()).not.toThrow()
  })

  it('restores the HTTP client, config and handlers', async () => {
    const client = http.getClient()
    const timeout = config.get('form.recentlySuccessfulDuration' as any)
    start(createFakeServer())
    config.set('form.recentlySuccessfulDuration' as any, 1)
    http.onRequest((c) => c)
    scope!.dispose()
    expect(http.getClient()).toBe(client)
    expect(config.get('form.recentlySuccessfulDuration' as any)).toBe(timeout)
  })

  it('removes router listeners registered inside the scope', async () => {
    const server = createFakeServer({ 'GET /a': { component: 'A' } })
    start(server)
    const listener = vi.fn()
    router.on('navigate', listener)
    scope!.dispose()
    start(server)
    await visit('/a')
    expect(listener).not.toHaveBeenCalled()
  })

  it('does not keep memory after 300 scopes', async () => {
    const gc = (window as any).gc as undefined | (() => void)
    const heap = () => (performance as any).memory?.usedJSHeapSize as number | undefined
    const run = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const server = createFakeServer({ 'GET /a': { component: 'A', props: { blob: 'x'.repeat(10_000) } } })
        start(server)
        await visit('/a')
        router.remember({ big: 'y'.repeat(10_000) })
        scope!.dispose()
      }
    }
    await run(50)
    gc?.()
    const before = heap()
    await run(300)
    gc?.()
    const after = heap()
    if (!gc || before === undefined || after === undefined) {
      return expect.soft(gc, 'run with --js-flags=--expose-gc to measure the heap').toBeDefined()
    }
    // 300 scopes * ~40 KB of props and state each would be ~12 MB if retained
    expect(after - before).toBeLessThan(3 * 1024 * 1024)
  })

  it('isolates scopes that boot the router with an initial page', async () => {
    createTestScope({ url: '/a' }).dispose()
    const s = createTestScope({ url: '/b' })
    const { swaps } = boot(makePage({ component: 'B', url: '/b' }))
    router.replaceProp('x', 1)
    await flush()
    expect(swaps.at(-1)).toMatchObject({ component: 'B', props: { x: 1 } })
    s.dispose()
  })

  it('does not follow a redirect issued by a disposed scope', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const server = createFakeServer({
      'POST /a': async () => {
        await gate
        return redirect('/b')
      },
      'GET /b': { component: 'B' },
    })
    start(server)
    router.post('/a')
    await flush()
    scope!.dispose()
    release()
    await flush(50)
    expect(server.requests.map((r) => r.path)).not.toContain('/b')
  })
})
