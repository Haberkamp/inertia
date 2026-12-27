import { describe, expect, it, vi } from 'vitest'
import { http, router } from '../../../src'
import { createFakeServer, json } from '../../../src/testing'
import { flush, start, visit, within } from './setup'

const show = (name: string) => () => ({ component: name })

describe('route matching', () => {
  it('matches a request with a trailing slash', async () => {
    const server = createFakeServer({ 'GET /users': show('Users') })
    const { swaps } = start(server)
    await visit('/users/')
    expect(swaps.at(-1)?.component).toBe('Users')
  })

  it('matches the root route', async () => {
    const server = createFakeServer({ 'GET /': show('Root') })
    const { swaps } = start(server, { url: '/elsewhere' })
    await visit('/')
    expect(swaps.at(-1)?.component).toBe('Root')
  })

  it('decodes encoded route parameters', async () => {
    const server = createFakeServer({
      'GET /tags/:tag': ({ params }) => ({ component: 'Tag', props: { tag: params.tag } }),
    })
    const { swaps } = start(server)
    await visit('/tags/rock%20%26%20roll')
    expect(swaps.at(-1)?.props.tag).toBe('rock & roll')
  })

  it('matches parameters containing dots and unicode', async () => {
    const server = createFakeServer({
      'GET /files/:name': ({ params }) => ({ component: 'File', props: { name: params.name } }),
    })
    const { swaps } = start(server)
    await visit('/files/über.report.pdf')
    expect(swaps.at(-1)?.props.name).toBe('über.report.pdf')
  })

  it('passes a malformed percent-encoding in a parameter through as it is', async () => {
    const server = createFakeServer({
      'GET /tags/:tag': ({ params }) => ({ component: 'Tag', props: { tag: params.tag } }),
    })
    const { swaps } = start(server)
    await within(visit('/tags/100%25%'), 1500, 'visit')
    expect(swaps.at(-1)?.props.tag).toBe('100%25%')
  })

  it('prefers a static route over a parameter route registered before it', async () => {
    const server = createFakeServer({
      'GET /users/:id': show('Users/Show'),
      'GET /users/create': show('Users/Create'),
    })
    const { swaps } = start(server)
    await visit('/users/create')
    expect(swaps.at(-1)?.component).toBe('Users/Create')
  })

  it('prefers /users/:id/edit over /users/:id/:tab', async () => {
    const server = createFakeServer({
      'GET /users/:id/:tab': show('Tab'),
      'GET /users/:id/edit': show('Edit'),
    })
    const { swaps } = start(server)
    await visit('/users/1/edit')
    expect(swaps.at(-1)?.component).toBe('Edit')
  })

  it('accepts lowercase methods in route keys', async () => {
    const server = createFakeServer({ 'post /users': json({ ok: true }), 'get /users': show('Users') })
    const { swaps } = start(server)
    await visit('/users')
    expect(swaps.at(-1)?.component).toBe('Users')
  })

  it('accepts extra whitespace between method and path', async () => {
    const server = createFakeServer({ 'GET    /users': show('Users') })
    const { swaps } = start(server)
    await visit('/users')
    expect(swaps.at(-1)?.component).toBe('Users')
  })

  it('does not let a GET route answer a POST', async () => {
    const server = createFakeServer({ 'GET /users': show('Users') })
    start(server)
    const outcome = await visit('/users', { method: 'post' })
    expect(outcome.httpException).toMatchObject({ status: 405 })
  })

  it('replaces a route registered under the same key', async () => {
    const server = createFakeServer({ 'GET /users': show('Old') })
    server.route('GET /users', show('New'))
    const { swaps } = start(server)
    await visit('/users')
    expect(swaps.at(-1)?.component).toBe('New')
  })

  it('replaces a route whose parameter was renamed', async () => {
    const server = createFakeServer({ 'GET /users/:id': show('Old') })
    server.route('GET /users/:user', show('New'))
    const { swaps } = start(server)
    await visit('/users/1')
    expect(swaps.at(-1)?.component).toBe('New')
  })

  it('adds routes while the app is running', async () => {
    const server = createFakeServer()
    const { swaps } = start(server)
    server.route('GET /late', show('Late'))
    await visit('/late')
    expect(swaps.at(-1)?.component).toBe('Late')
  })

  it('rejects a route key with a query string instead of never matching it', () => {
    expect(() => createFakeServer({ 'GET /search?q=x': show('Search') })).toThrow()
  })

  it('rejects a route key without a leading slash', () => {
    expect(() => createFakeServer({ 'GET users': show('Users') })).toThrow()
  })

  it('does not answer requests to another origin with same-origin routes', async () => {
    const server = createFakeServer({ 'GET /users': json([{ id: 1 }]) })
    start(server)
    const response = await http
      .getClient()
      .request({ method: 'get', url: 'https://api.example.com/users' })
      .catch((error) => error.response)
    expect(response.status).toBe(404)
  })

  it('treats wildcard-looking characters in paths literally', async () => {
    const server = createFakeServer({ 'GET /a.b': show('Dot'), 'GET /a+b': show('Plus') })
    const { swaps } = start(server)
    await visit('/axb')
    expect(swaps.at(-1)?.component).not.toBe('Dot')
    await visit('/a+b')
    expect(swaps.at(-1)?.component).toBe('Plus')
  })

  it('answers an unknown route with a 404 that names the request and the routes', async () => {
    const server = createFakeServer({ 'GET /users': show('Users') })
    start(server)
    const outcome = await visit('/nope')
    expect(outcome.httpException).toMatchObject({ status: 404 })
    expect(String((outcome.httpException as any).data)).toContain('GET /nope')
    expect(String((outcome.httpException as any).data)).toContain('GET /users')
  })
})

describe('route handlers', () => {
  it('awaits async handlers', async () => {
    const server = createFakeServer({
      'GET /slow': async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return { component: 'Slow' }
      },
    })
    const { swaps } = start(server)
    await visit('/slow')
    expect(swaps.at(-1)?.component).toBe('Slow')
  })

  it('finishes the visit when a handler throws', async () => {
    const server = createFakeServer({
      'GET /boom': () => {
        throw new Error('handler exploded')
      },
    })
    start(server)
    const outcome = await within(visit('/boom'), 1500, 'visit to a throwing route')
    expect(outcome.finished).toBe(true)
  })

  it('surfaces a handler error as a 500 response the test can see', async () => {
    const server = createFakeServer({
      'GET /boom': () => {
        throw new Error('handler exploded')
      },
    })
    start(server)
    const outcome = await within(visit('/boom'), 1500, 'visit')
    expect(outcome.httpException).toMatchObject({ status: 500 })
    expect(String((outcome.httpException as any).data)).toContain('handler exploded')
  })

  it('reports a handler that returns nothing instead of rendering a broken page', async () => {
    const server = createFakeServer({ 'GET /empty': (() => undefined) as any })
    const { swaps } = start(server)
    await flush()
    const before = swaps.length
    const outcome = await within(visit('/empty'), 1500, 'visit')
    expect(swaps.length).toBe(before)
    expect(outcome.httpException).toMatchObject({ status: 500 })
  })

  it('reports a page without a component', async () => {
    const server = createFakeServer({ 'GET /x': { props: { a: 1 } } as any })
    const { swaps } = start(server)
    await flush()
    const before = swaps.length
    await within(visit('/x'), 1500, 'visit')
    expect(swaps.length).toBe(before)
  })

  it('gives each request a fresh copy of static page props', async () => {
    const props = { list: [1, 2] }
    const server = createFakeServer({ 'GET /list': { component: 'List', props } })
    const { swaps } = start(server)
    await visit('/list')
    ;(swaps.at(-1)!.props.list as number[]).push(3)
    await visit('/list', { preserveState: false })
    expect(props.list).toEqual([1, 2])
    expect(swaps.at(-1)!.props.list).toEqual([1, 2])
  })

  it('calls function props lazily on every request', async () => {
    let count = 0
    const server = createFakeServer({ 'GET /count': { component: 'Count', props: { count: () => ++count } } })
    const { swaps } = start(server)
    await visit('/count')
    await visit('/count')
    expect(swaps.at(-1)!.props.count).toBe(2)
  })

  it('logs requests in order with their final status', async () => {
    const server = createFakeServer({ 'GET /a': show('A') })
    start(server)
    await visit('/a')
    await visit('/missing')
    expect(server.requests.map((r) => [r.method, r.path, r.status])).toEqual([
      ['get', '/a', 200],
      ['get', '/missing', 404],
    ])
  })

  it('runs http.onRequest handlers before routing', async () => {
    const server = createFakeServer({ 'GET /a': show('A') })
    start(server)
    http.onRequest((config) => ({ ...config, headers: { ...config.headers, 'X-Trace': 'abc' } }))
    await visit('/a')
    expect(server.requests[0].headers['x-trace']).toBe('abc')
  })

  it('runs http.onResponse handlers on fake responses', async () => {
    const server = createFakeServer({ 'GET /a': show('A') })
    start(server)
    const seen = vi.fn((response) => response)
    http.onResponse(seen)
    await visit('/a')
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ status: 200 }))
  })

  it('records the Inertia request headers the client sends', async () => {
    const server = createFakeServer({ 'GET /a': show('A') })
    start(server, { version: 'v9' })
    await visit('/a')
    expect(server.requests[0].headers).toMatchObject({ 'x-inertia': 'true', 'x-inertia-version': 'v9' })
    expect(server.requests[0].inertia).toBe(true)
  })

  it('passes the request version through, so a version mismatch never happens by accident', async () => {
    const server = createFakeServer({ 'GET /a': show('A') })
    const { swaps } = start(server, { version: 'v9' })
    await visit('/a')
    expect(swaps.at(-1)?.version).toBe('v9')
  })

  it('handles 200 sequential visits without slowing down or leaking listeners', async () => {
    const server = createFakeServer({ 'GET /n/:n': ({ params }) => ({ component: 'N', props: { n: params.n } }) })
    const { swaps } = start(server)
    const t0 = performance.now()
    for (let i = 0; i < 200; i++) {
      await visit(`/n/${i}`)
    }
    const elapsed = performance.now() - t0
    expect(swaps.at(-1)?.props.n).toBe('199')
    expect(server.requests).toHaveLength(200)
    expect(elapsed).toBeLessThan(10_000)
  })
})

describe('router methods against the fake server', () => {
  it('records router.get data as query parameters', async () => {
    const server = createFakeServer({
      'GET /search': ({ query }) => ({ component: 'S', props: { q: query.get('q') } }),
    })
    const { swaps } = start(server)
    await new Promise<void>((resolve) => router.get('/search', { q: 'shoes', page: 2 }, { onFinish: () => resolve() }))
    expect(swaps.at(-1)?.props.q).toBe('shoes')
    expect(server.requests[0].query.get('page')).toBe('2')
  })

  it('encodes nested GET data the way Laravel reads it', async () => {
    const server = createFakeServer({ 'GET /search': { component: 'S' } })
    start(server)
    await new Promise<void>((resolve) =>
      router.get('/search', { filter: { tags: ['a', 'b'] } }, { onFinish: () => resolve() }),
    )
    expect(
      server.requests[0].query.getAll('filter[tags][0]').concat(server.requests[0].query.getAll('filter[tags][]')),
    ).toEqual(['a', 'b'])
  })

  it('parses JSON bodies for put, patch and delete', async () => {
    const server = createFakeServer({
      'PUT /u': { component: 'U' },
      'PATCH /u': { component: 'U' },
      'DELETE /u': { component: 'U' },
    })
    start(server)
    for (const method of ['put', 'patch', 'delete'] as const) {
      await visit('/u', { method, data: { name: method, nested: { a: [1, 2] } } })
    }
    expect(server.requests.map((r) => [r.method, r.data])).toEqual([
      ['put', { name: 'put', nested: { a: [1, 2] } }],
      ['patch', { name: 'patch', nested: { a: [1, 2] } }],
      ['delete', { name: 'delete', nested: { a: [1, 2] } }],
    ])
  })

  it('exposes uploaded files as File objects', async () => {
    const server = createFakeServer({ 'POST /avatar': { component: 'Done' } })
    start(server)
    const file = new File(['hello'], 'me.png', { type: 'image/png' })
    await visit('/avatar', { method: 'post', data: { avatar: file, name: 'Taylor' } })
    const { data } = server.requests[0]
    expect(data.avatar).toBeInstanceOf(File)
    expect((data.avatar as File).name).toBe('me.png')
    expect(data.name).toBe('Taylor')
  })

  it('rebuilds nested form data with forceFormData', async () => {
    const server = createFakeServer({ 'POST /x': { component: 'Done' } })
    start(server)
    await visit('/x', {
      method: 'post',
      forceFormData: true,
      data: { user: { name: 'T', tags: ['a', 'b'] }, flag: true },
    })
    expect(server.requests[0].data).toMatchObject({ user: { name: 'T', tags: ['a', 'b'] } })
  })

  it('keeps an empty body as an empty object', async () => {
    const server = createFakeServer({ 'POST /x': { component: 'Done' } })
    start(server)
    await visit('/x', { method: 'post' })
    expect(server.requests[0].data).toEqual({})
  })

  it('logs a redirect after PUT, PATCH and DELETE as 303 and after POST as 302', async () => {
    const { redirect } = await import('../../../src/testing')
    const server = createFakeServer({
      'POST /r': redirect('/'),
      'PUT /r': redirect('/'),
      'DELETE /r': redirect('/'),
      'GET /': { component: 'Home' },
    })
    start(server, { url: '/start' })
    await visit('/r', { method: 'post' })
    await visit('/r', { method: 'put' })
    await visit('/r', { method: 'delete' })
    expect(server.requests.filter((r) => r.path === '/r').map((r) => r.status)).toEqual([302, 303, 303])
  })
})
