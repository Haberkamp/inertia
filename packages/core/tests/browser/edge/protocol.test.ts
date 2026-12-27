import { client as precognition } from 'laravel-precognition'
import { describe, expect, it, vi } from 'vitest'
import { http, router } from '../../../src'
import {
  back,
  createFakeServer,
  defer,
  errors,
  json,
  location,
  optional,
  redirect,
  response,
} from '../../../src/testing'
import { flush, origin, scope, start, visit, within } from './setup'

describe('redirects', () => {
  it('follows a chain of redirects', async () => {
    const server = createFakeServer({
      'POST /a': redirect('/b'),
      'GET /b': redirect('/c'),
      'GET /c': { component: 'C' },
    })
    const { swaps } = start(server)
    await visit('/a', { method: 'post' })
    expect(swaps.at(-1)).toMatchObject({ component: 'C', url: '/c' })
    expect(scope!.history.url).toBe(`${origin}/c`)
  })

  it('stops a redirect loop instead of hanging', async () => {
    const server = createFakeServer({ 'GET /loop': redirect('/loop') })
    start(server)
    const outcome = await within(visit('/loop'), 2000, 'redirect loop')
    expect(outcome.httpException).toMatchObject({ status: 500 })
    expect(String((outcome.httpException as any).data)).toContain('Too many redirects')
    expect(server.requests).toHaveLength(21)
  })

  it('stops a two-route redirect loop', async () => {
    const server = createFakeServer({ 'GET /a': redirect('/b'), 'GET /b': redirect('/a') })
    start(server)
    const outcome = await within(visit('/a'), 2000, 'redirect loop')
    expect(outcome.finished).toBe(true)
  })

  it('answers a redirect to an unknown route with a 404', async () => {
    const server = createFakeServer({ 'POST /a': redirect('/gone') })
    start(server)
    const outcome = await visit('/a', { method: 'post' })
    expect(outcome.httpException).toMatchObject({ status: 404 })
  })

  // A browser blocks this redirect for an XHR, so the fake points to location() instead of pretending it worked
  it('fails a redirect to another origin and points to location()', async () => {
    const server = createFakeServer({
      'POST /pay': redirect('https://checkout.stripe.test/session/1'),
      'GET /session/1': { component: 'Wrong' },
    })
    const { swaps } = start(server)
    const outcome = await within(visit('/pay', { method: 'post' }), 1500, 'external redirect')
    expect(swaps.at(-1)?.component).not.toBe('Wrong')
    expect(outcome.httpException).toMatchObject({ status: 500 })
    expect(String((outcome.httpException as any).data)).toContain('location(')
    expect(scope!.history.fullPageVisits).toEqual([])
  })

  // Browsers drop the fragment of a redirect target for XHR, so only the query string survives
  it('keeps the query string of a redirect target', async () => {
    const server = createFakeServer({
      'POST /a': redirect('/b?tab=2#notes'),
      'GET /b': ({ query }) => ({ component: 'B', props: { tab: query.get('tab') } }),
    })
    const { swaps } = start(server)
    await visit('/a', { method: 'post' })
    expect(swaps.at(-1)).toMatchObject({ component: 'B', props: { tab: '2' } })
    expect(scope!.history.url).toBe(`${origin}/b?tab=2`)
  })

  it('sends back() to the current page including its query string', async () => {
    const server = createFakeServer({
      'POST /like': back(),
      'GET /posts': ({ query }) => ({ component: 'Posts', props: { page: query.get('page') } }),
    })
    const { swaps } = start(server, { component: 'Posts', url: '/posts?page=3' })
    await visit('/like', { method: 'post' })
    expect(swaps.at(-1)).toMatchObject({ component: 'Posts', url: '/posts?page=3', props: { page: '3' } })
  })

  it('re-renders the current page on back() even without a route for it', async () => {
    const server = createFakeServer({ 'POST /like': back({ flash: { message: 'Liked' } }) })
    const { swaps } = start(server, { component: 'Post', url: '/posts/1', props: { errors: {}, title: 'Hi' } })
    await visit('/like', { method: 'post' })
    expect(swaps.at(-1)).toMatchObject({ component: 'Post', props: { title: 'Hi' }, flash: { message: 'Liked' } })
  })

  it('clears flash data on the next visit', async () => {
    const server = createFakeServer({
      'POST /save': redirect('/done', { flash: { message: 'Saved' } }),
      'GET /done': { component: 'Done' },
      'GET /other': { component: 'Other' },
    })
    const { swaps } = start(server)
    await visit('/save', { method: 'post' })
    expect(swaps.at(-1)?.flash).toEqual({ message: 'Saved' })
    await visit('/other')
    expect(swaps.at(-1)?.flash).toEqual({})
  })

  it('does not forward the request body to the redirected GET', async () => {
    const server = createFakeServer({ 'POST /a': redirect('/b'), 'GET /b': { component: 'B' } })
    start(server)
    await visit('/a', { method: 'post', data: { secret: 'x' } })
    expect(server.requests[1]).toMatchObject({ method: 'get', path: '/b', data: {} })
  })

  it('drops partial reload headers when following a redirect', async () => {
    const server = createFakeServer({ 'GET /a': redirect('/b'), 'GET /b': { component: 'B', props: { x: 1, y: 2 } } })
    const { swaps } = start(server, { component: 'B', url: '/a' })
    await visit('/a', { only: ['x'] })
    expect(server.requests[1].partial).toBeNull()
    expect(swaps.at(-1)?.props).toMatchObject({ x: 1, y: 2 })
  })
})

describe('validation errors', () => {
  const routes = () => ({
    'GET /form': ({ query }: any) => ({ component: 'Form', props: { step: query.get('step') ?? '1' } }),
    'POST /form': errors({ name: 'Required', 'items.0.qty': 'Too many' }),
  })

  it('redirects back to the form with the errors and the form props', async () => {
    const server = createFakeServer(routes())
    const { swaps } = start(server, { component: 'Form', url: '/form?step=2' })
    const outcome = await visit('/form', { method: 'post' })
    expect(outcome.error).toEqual({ name: 'Required', 'items.0.qty': 'Too many' })
    expect(swaps.at(-1)).toMatchObject({ component: 'Form', url: '/form?step=2', props: { step: '2' } })
  })

  it('nests errors under the error bag', async () => {
    const server = createFakeServer(routes())
    const { swaps } = start(server, { component: 'Form', url: '/form' })
    await visit('/form', { method: 'post', errorBag: 'createUser' })
    expect(swaps.at(-1)?.props.errors).toEqual({ createUser: { name: 'Required', 'items.0.qty': 'Too many' } })
  })

  it('clears errors on the next successful visit', async () => {
    const server = createFakeServer({ ...routes(), 'GET /other': { component: 'Other' } })
    const { swaps } = start(server, { component: 'Form', url: '/form' })
    await visit('/form', { method: 'post' })
    await visit('/other')
    expect(swaps.at(-1)?.props.errors).toEqual({})
  })

  it('answers non-Inertia requests with a 422 JSON body', async () => {
    const server = createFakeServer({ 'POST /api/users': errors({ email: 'Taken' }) })
    start(server)
    const error = await http
      .getClient()
      .request({ method: 'post', url: '/api/users', data: {} })
      .catch((e) => e)
    expect(error.response.status).toBe(422)
    expect(JSON.parse(error.response.data)).toEqual({
      message: 'The given data was invalid.',
      errors: { email: 'Taken' },
    })
  })

  it('treats errors({}) as a successful redirect back with no errors', async () => {
    const server = createFakeServer({ 'POST /form': errors({}) })
    const { swaps } = start(server, { component: 'Form', url: '/form' })
    const outcome = await visit('/form', { method: 'post' })
    expect(outcome.error).toBeNull()
    expect(swaps.at(-1)?.props.errors).toEqual({})
  })

  it('accepts arrays of messages like Laravel sends without withoutErrorArrays', async () => {
    const server = createFakeServer({ 'POST /form': errors({ name: ['Required', 'Too short'] } as any) })
    const { swaps } = start(server, { component: 'Form', url: '/form' })
    await visit('/form', { method: 'post' })
    expect(swaps.at(-1)?.props.errors).toEqual({ name: ['Required', 'Too short'] })
  })

  it('keeps errors a route already returns when no validation failed', async () => {
    const server = createFakeServer({ 'GET /x': { component: 'X', props: { errors: { a: 'from route' } } } })
    const { swaps } = start(server)
    await visit('/x')
    expect(swaps.at(-1)?.props.errors).toEqual({ a: 'from route' })
  })
})

describe('partial reloads and lazy props', () => {
  it('only evaluates requested function props', async () => {
    const heavy = vi.fn(() => 'heavy')
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { light: 'l', heavy } } })
    const { swaps } = start(server, { component: 'P', url: '/p' })
    await visit('/p', { only: ['light'] })
    expect(heavy).not.toHaveBeenCalled()
    expect(swaps.at(-1)?.props).toMatchObject({ light: 'l' })
  })

  it('honors except', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { a: 1, b: 2 } } })
    const { swaps } = start(server, { component: 'P', url: '/p', props: { errors: {}, a: 0, b: 0 } })
    await visit('/p', { except: ['b'] })
    expect(server.requests[0].partial).toMatchObject({ except: ['b'] })
    expect(swaps.at(-1)?.props).toMatchObject({ a: 1, b: 0 })
  })

  it('supports dot paths in only, like Laravel does', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { user: { name: 'T', posts: [1] } } } })
    const { swaps } = start(server, {
      component: 'P',
      url: '/p',
      props: { errors: {}, user: { name: 'old', posts: [] } },
    })
    await visit('/p', { only: ['user.name'] })
    expect((swaps.at(-1)?.props.user as any)?.name).toBe('T')
  })

  it('drops nested paths listed in except', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { user: { name: 'T', posts: [1] } } } })
    start(server, { component: 'P', url: '/p' })
    await visit('/p', { except: ['user.posts'] })
    expect(server.requests[0].partial).toMatchObject({ except: ['user.posts'] })
    const sent = await server.request({
      method: 'get',
      url: '/p',
      headers: { 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'P', 'X-Inertia-Partial-Except': 'user.posts' },
    })
    expect(JSON.parse(sent.data).props.user).toEqual({ name: 'T' })
  })

  it('always includes errors in a partial reload', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { a: 1 } } })
    const { swaps } = start(server, { component: 'P', url: '/p' })
    await visit('/p', { only: ['a'] })
    expect(swaps.at(-1)?.props.errors).toEqual({})
  })

  it('returns every prop when the partial component differs', async () => {
    const server = createFakeServer({ 'GET /p': { component: 'Other', props: { a: 1, b: 2 } } })
    const { swaps } = start(server, { component: 'P', url: '/p' })
    await visit('/p', { only: ['a'] })
    expect(swaps.at(-1)?.props).toMatchObject({ a: 1, b: 2 })
  })

  it('loads optional props only when asked for', async () => {
    const resolve = vi.fn(() => 'opt')
    const server = createFakeServer({ 'GET /p': { component: 'P', props: { o: optional(resolve) } } })
    const { swaps } = start(server, { component: 'P', url: '/p' })
    await visit('/p')
    expect(swaps.at(-1)?.props).not.toHaveProperty('o')
    expect(resolve).not.toHaveBeenCalled()
    await visit('/p', { only: ['o'] })
    expect(swaps.at(-1)?.props.o).toBe('opt')
  })

  it('loads each deferred group in its own request', async () => {
    const server = createFakeServer({
      'GET /d': {
        component: 'D',
        props: { a: defer(() => 'A'), b: defer(() => 'B', 'slow'), c: defer(() => 'C', 'slow') },
      },
    })
    const { swaps } = start(server)
    await visit('/d')
    await vi.waitFor(() => expect(swaps.at(-1)?.props).toMatchObject({ a: 'A', b: 'B', c: 'C' }))
    const partials = server.requests.filter((r) => r.partial).map((r) => r.partial!.only!.slice().sort())
    expect(partials).toEqual(expect.arrayContaining([['a'], ['b', 'c']]))
    expect(partials).toHaveLength(2)
  })

  it('sends a deferred prop that resolves to a promise', async () => {
    const server = createFakeServer({ 'GET /d': { component: 'D', props: { a: defer(async () => 'A') } } })
    const { swaps } = start(server)
    await visit('/d')
    await vi.waitFor(() => expect(swaps.at(-1)?.props.a).toBe('A'))
  })

  it('serializes props that contain Dates the way JSON would', async () => {
    const server = createFakeServer({ 'GET /t': { component: 'T', props: { at: new Date('2026-01-02T03:04:05Z') } } })
    const { swaps } = start(server)
    await visit('/t')
    expect(swaps.at(-1)?.props.at).toBe('2026-01-02T03:04:05.000Z')
  })

  it('drops undefined props and keeps null ones, like a JSON response', async () => {
    const server = createFakeServer({ 'GET /t': { component: 'T', props: { gone: undefined, empty: null } } })
    const { swaps } = start(server)
    await visit('/t')
    expect(swaps.at(-1)?.props).not.toHaveProperty('gone')
    expect(swaps.at(-1)?.props.empty).toBeNull()
  })
})

describe('location visits and raw responses', () => {
  it('records an Inertia location visit without leaving the page', async () => {
    const server = createFakeServer({ 'GET /out': location('https://example.com/landing') })
    start(server)
    await visit('/out')
    expect(scope!.history.fullPageVisits).toEqual(['https://example.com/landing'])
    expect(window.location.origin).toBe(origin)
  })

  it('shows a non-Inertia 500 response as an HTTP exception', async () => {
    const server = createFakeServer({
      'GET /err': response({ status: 500, data: '<h1>Server Error</h1>', headers: { 'content-type': 'text/html' } }),
    })
    start(server)
    const outcome = await visit('/err')
    expect(outcome.httpException).toMatchObject({ status: 500 })
  })

  it('removes the error modal when the scope is disposed', async () => {
    const server = createFakeServer({ 'GET /err': response({ status: 500, data: '<h1>Server Error</h1>' }) })
    start(server)
    await new Promise<void>((resolve) => router.visit('/err', { onFinish: () => resolve() }))
    await flush()
    scope!.dispose()
    expect(document.querySelectorAll('dialog, iframe')).toHaveLength(0)
  })

  it('answers plain HTTP requests with a 200 JSON page object when the route returns a page', async () => {
    const server = createFakeServer({ 'GET /api/me': { id: 1 } as any })
    start(server)
    const res = await http.getClient().request({ method: 'get', url: '/api/me' })
    expect(JSON.parse(res.data)).toEqual({ id: 1 })
  })

  it('sends custom headers and status from json()', async () => {
    const server = createFakeServer({ 'POST /api/x': json({ ok: true }, 201, { 'x-request-id': '42' }) })
    start(server)
    const res = await http.getClient().request({ method: 'post', url: '/api/x' })
    expect(res.status).toBe(201)
    expect(res.headers['x-request-id']).toBe('42')
  })

  it('rejects json() responses with a 4xx status', async () => {
    const server = createFakeServer({ 'GET /api/x': json({ message: 'Forbidden' }, 403) })
    start(server)
    const error = await http
      .getClient()
      .request({ method: 'get', url: '/api/x' })
      .catch((e) => e)
    expect(error.response.status).toBe(403)
  })
})

describe('Precognition', () => {
  it('only reports errors for the fields being validated', async () => {
    const server = createFakeServer({ 'POST /users': errors({ name: 'Required', email: 'Invalid' }) })
    start(server)
    const onValidationError = vi.fn()
    await precognition
      .post('/users', { name: '' }, { headers: { 'Precognition-Validate-Only': 'name' }, onValidationError })
      .catch(() => {})
    expect(onValidationError).toHaveBeenCalledOnce()
    expect(onValidationError.mock.calls[0][0].data.errors).toEqual({ name: 'Required' })
  })

  it('reports success when the validated fields pass even if others fail', async () => {
    const server = createFakeServer({ 'POST /users': errors({ email: 'Invalid' }) })
    start(server)
    const onSuccess = vi.fn()
    await precognition.post('/users', {}, { headers: { 'Precognition-Validate-Only': 'name' }, onSuccess })
    expect(onSuccess).toHaveBeenCalled()
  })

  it('only runs validate for Precognition requests, never the handler', async () => {
    const handle = vi.fn(() => redirect('/'))
    const server = createFakeServer({ 'POST /users': { validate: () => {}, handle } })
    start(server)
    const onSuccess = vi.fn()
    await precognition.post('/users', {}, { onSuccess })
    expect(server.requests[0].precognitive).toBe(true)
    expect(onSuccess).toHaveBeenCalled()
    expect(handle).not.toHaveBeenCalled()
  })

  it('reports errors from validate to Precognition requests', async () => {
    const handle = vi.fn(() => redirect('/'))
    const server = createFakeServer({
      'POST /users': { validate: ({ data }) => (data.name ? null : { name: 'Required' }), handle },
    })
    start(server)
    const onValidationError = vi.fn()
    await precognition.post('/users', {}, { onValidationError }).catch(() => {})
    expect(onValidationError.mock.calls[0][0].data.errors).toEqual({ name: 'Required' })
    expect(handle).not.toHaveBeenCalled()
  })

  it('runs validate before the handler for normal submits', async () => {
    const server = createFakeServer({
      'GET /form': { component: 'Form' },
      'POST /form': { validate: ({ data }) => (data.name ? null : { name: 'Required' }), handle: redirect('/done') },
      'GET /done': { component: 'Done' },
    })
    const { swaps } = start(server, { component: 'Form', url: '/form' })
    const failed = await visit('/form', { method: 'post', data: { name: '' } })
    expect(failed.error).toEqual({ name: 'Required' })
    await visit('/form', { method: 'post', data: { name: 'Taylor' } })
    expect(swaps.at(-1)?.component).toBe('Done')
  })

  it('leaves non-Precognition fetch requests alone inside a scope', async () => {
    const server = createFakeServer()
    start(server)
    const original = vi.spyOn(globalThis, 'fetch')
    await fetch('data:text/plain,hi').then((r) => r.text())
    expect(server.requests).toHaveLength(0)
    original.mockRestore()
  })
})
