import { isEqual } from 'es-toolkit'
import { formDataToObject } from './formObject'
import { http } from './http'
import { HttpCancelledError, HttpResponseError } from './httpErrors'
import { stringifyJson } from './json'
import { page as currentPage } from './page'
import type { Errors, HttpClient, HttpRequestConfig, HttpResponse, Page, PageProps } from './types'
import { hrefToUrl } from './url'

export interface FakeRequest {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
  url: URL
  /** The URL's path, without the query string. */
  path: string
  /** Values of the `:name` segments in the route. */
  params: Record<string, string>
  query: URLSearchParams
  /** The request body, or an empty object for requests without one. */
  data: Record<string, any>
  /** Request headers, with lowercase names. */
  headers: Record<string, string>
  /** Whether Inertia made the request, as opposed to `useHttp` or a plain HTTP call. */
  inertia: boolean
  /** The props a partial reload asked for, or `null` for full requests. */
  partial: { component: string; only?: string[]; except?: string[] } | null
  precognitive: boolean
  /** The fields a Precognition request validates, or `null` to validate everything. */
  validateOnly: string[] | null
  errorBag: string | null
}

export interface FakeRequestLog extends FakeRequest {
  /** The status the fake server responded with. */
  status: number
  /** Whether the request was aborted before the server answered it. */
  cancelled: boolean
}

/** A page for Inertia to render. Missing fields are filled in from the request. */
export type FakePage = Partial<Omit<Page, 'props'>> & { component: string; props?: PageProps }

export type FakeResult = FakePage | FakeResponse

export type FakeHandler = (request: FakeRequest) => FakeResult | Promise<FakeResult>

/**
 * A route that validates its request before handling it. Precognition requests only run
 * `validate`, the way Laravel only runs a form request's rules for them.
 */
export interface FakeRoute {
  /** Returns the request's validation errors, or nothing when it passes. */
  validate: (request: FakeRequest) => Errors | null | undefined | void | Promise<Errors | null | undefined | void>
  handle: FakeHandler | FakeResult
}

export type FakeRouteDefinition = FakeHandler | FakeResult | FakeRoute

/** Routes keyed by `'METHOD /path/:param'`. A key without a method matches GET requests. */
export type FakeRoutes = Record<string, FakeRouteDefinition>

export interface FakeServerOptions {
  /** Milliseconds to wait before responding, to see loading states. */
  delay?: number
}

/** Narrows `received()` to requests that sent all of these. */
export interface FakeRequestFilter {
  /** Body fields, each compared deeply. Fields left out may have any value. */
  data?: Record<string, unknown>
  /** Header values, by name in any case. Headers left out may have any value. */
  headers?: Record<string, string>
  /** The props a partial reload asked for, in any order. */
  partial?: string[]
}

export interface FakeServer extends HttpClient {
  /** Every request the server received, in order. */
  readonly requests: FakeRequestLog[]
  /** Adds a route, or replaces one with the same key. */
  route(key: string, handler: FakeRouteDefinition): void
  /**
   * The requests to a route, in order, such as `received('POST /users')` or `received('GET /users/:id')`.
   * A filter keeps the requests that sent the given data, headers or partial props.
   */
  received(route: string, filter?: FakeRequestFilter): FakeRequestLog[]
}

/** Browsers give up after 20 redirects, and so does the fake server. */
const MAX_REDIRECTS = 20

type FlashOption = { flash?: Page['flash'] }

const fakeResponse = Symbol('inertia.fakeResponse')
const lazyProp = Symbol('inertia.lazyProp')

type FakeResponse = { [fakeResponse]: true } & (
  | { type: 'redirect'; url: string | null; flash?: Page['flash'] }
  | { type: 'errors'; errors: Errors; flash?: Page['flash'] }
  | { type: 'location'; url: string }
  | { type: 'http'; status: number; data: unknown; headers: Record<string, string> }
)

type LazyProp = { [lazyProp]: 'defer' | 'optional'; resolve: () => unknown; group: string }

/** Redirects to another URL, which the fake server then answers with a GET request. */
export const redirect = (url: string, { flash }: FlashOption = {}): FakeResponse => ({
  [fakeResponse]: true,
  type: 'redirect',
  url,
  flash,
})

/** Redirects back to the page the request came from. */
export const back = ({ flash }: FlashOption = {}): FakeResponse => ({
  [fakeResponse]: true,
  type: 'redirect',
  url: null,
  flash,
})

/**
 * Fails validation. Inertia requests are redirected back with the errors, and
 * Precognition requests receive a 422 response.
 */
export const errors = (errors: Errors, { flash }: FlashOption = {}): FakeResponse => ({
  [fakeResponse]: true,
  type: 'errors',
  errors,
  flash,
})

/** Makes Inertia perform a full page visit, like `Inertia::location()`. */
export const location = (url: string): FakeResponse => ({ [fakeResponse]: true, type: 'location', url })

/** Responds with JSON, for `useHttp` and other plain HTTP requests. */
export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): FakeResponse => ({
  [fakeResponse]: true,
  type: 'http',
  status,
  data: stringifyJson(data),
  headers: { 'content-type': 'application/json', ...headers },
})

/** Responds with anything, such as an HTML error page. */
export const response = ({
  status = 200,
  data = '',
  headers = {},
}: {
  status?: number
  data?: unknown
  headers?: Record<string, string>
}): FakeResponse => ({ [fakeResponse]: true, type: 'http', status, data, headers })

/** A prop that is left out of the first response and loaded right after, like `Inertia::defer()`. */
export const defer = <T>(resolve: () => T, group = 'default'): T =>
  ({ [lazyProp]: 'defer', resolve, group }) satisfies LazyProp as unknown as T

/** A prop that is only included when a partial reload asks for it, like `Inertia::optional()`. */
export const optional = <T>(resolve: () => T): T =>
  ({ [lazyProp]: 'optional', resolve, group: 'default' }) satisfies LazyProp as unknown as T

const isFakeResponse = (value: unknown): value is FakeResponse =>
  typeof value === 'object' && value !== null && fakeResponse in value

const isLazyProp = (value: unknown): value is LazyProp =>
  typeof value === 'object' && value !== null && lazyProp in value

const list = (value: string | undefined): string[] | undefined =>
  value === undefined || value === '' ? undefined : value.split(',')

const normalizeHeaders = (headers: HttpRequestConfig['headers'] = {}): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key.toLowerCase(), String(value)]),
  )

const parseData = (data: unknown): Record<string, any> => {
  if (data === undefined || data === null || data === '') {
    return {}
  }

  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    return formDataToObject(data)
  }

  if (data instanceof URLSearchParams) {
    return Object.fromEntries(data)
  }

  if (typeof data === 'string') {
    try {
      return JSON.parse(data)
    } catch {
      return { body: data }
    }
  }

  return data as Record<string, any>
}

type CompiledRoute = {
  key: string
  method: string
  pattern: RegExp
  names: string[]
  handler: FakeRouteDefinition
}

const isFakeRoute = (value: unknown): value is FakeRoute =>
  typeof value === 'object' && value !== null && typeof (value as FakeRoute).validate === 'function'

const compileRoute = (key: string): Omit<CompiledRoute, 'handler'> => {
  const [method, path] = key.trim().includes(' ') ? key.trim().split(/\s+/, 2) : ['GET', key.trim()]

  if (!path.startsWith('/') || /[?#]/.test(path)) {
    throw new Error(
      `The fake server route "${key}" is invalid. A route path starts with "/" and has no query string or hash; ` +
        'read query parameters from `request.query` instead.',
    )
  }

  const names: string[] = []
  const source = path
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        names.push(segment.slice(1))
        return '([^/]+)'
      }

      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('/')

  return { key, method: method.toLowerCase(), pattern: new RegExp(`^${source}/?$`), names }
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)

    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new HttpCancelledError('Request was cancelled'))
    })
  })

/** Settles like the promise, or rejects once the signal aborts, the way a browser drops a request mid-flight. */
const untilAborted = <T>(promise: Promise<T>, signal: AbortSignal | undefined, url: string): Promise<T> =>
  signal
    ? Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          const cancel = () => reject(new HttpCancelledError('Request was cancelled', url))

          if (signal.aborted) {
            cancel()
          }

          signal.addEventListener('abort', cancel, { once: true })
        }),
      ])
    : promise

const decodeParam = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    // Like Laravel's router, a malformed escape sequence is passed on as it is
    return value
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const prototype = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

type PartialRequest = NonNullable<FakeRequest['partial']>

const isSameOrDescendant = (path: string, parent: string): boolean => path === parent || path.startsWith(`${parent}.`)

/**
 * Like inertia-laravel, a dot path is sent when it matches an `only` path, sits below one,
 * or leads to one, unless it matches an `except` path or sits below one.
 */
const isRequested = (path: string, { only, except }: PartialRequest): boolean =>
  (!only || only.some((candidate) => isSameOrDescendant(path, candidate) || candidate.startsWith(`${path}.`))) &&
  !except?.some((candidate) => isSameOrDescendant(path, candidate))

/** Whether the partial request picks or drops paths inside this one, so its value has to be filtered too. */
const isNarrowedBelow = (path: string, { only, except }: PartialRequest): boolean =>
  !!except?.some((candidate) => candidate.startsWith(`${path}.`)) ||
  (!!only?.some((candidate) => candidate.startsWith(`${path}.`)) &&
    !only.some((candidate) => isSameOrDescendant(path, candidate)))

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error)
  }

  return error.stack?.includes(error.message) ? error.stack : `${error.name}: ${error.message}\n${error.stack ?? ''}`
}

/**
 * An HTTP client that answers requests with route handlers instead of a server,
 * following the Inertia protocol.
 */
export function createFakeServer(routes: FakeRoutes = {}, { delay = 0 }: FakeServerOptions = {}): FakeServer {
  const compiled = new Map<string, CompiledRoute>()
  const requests: FakeRequestLog[] = []

  const route = (key: string, handler: FakeRouteDefinition) => {
    const route = { ...compileRoute(key), handler }

    compiled.set(`${route.method} ${route.pattern.source}`, route)
  }

  Object.entries(routes).forEach(([key, handler]) => route(key, handler))

  const routePath = (url: URL) => url.pathname.replace(/\/+$/, '') || '/'

  // Like most routers, a static route like /users/create wins over /users/:id
  const candidates = () => [...compiled.values()].sort((a, b) => a.names.length - b.names.length)

  const match = (method: string, path: string) => {
    for (const candidate of candidates()) {
      const matches = candidate.method === method ? candidate.pattern.exec(path) : null

      if (matches) {
        const params = Object.fromEntries(candidate.names.map((name, index) => [name, decodeParam(matches[index + 1])]))

        return { route: candidate, params }
      }
    }

    return null
  }

  const allowedMethods = (path: string): string[] => [
    ...new Set(
      candidates()
        .filter((candidate) => candidate.pattern.test(path))
        .map((candidate) => candidate.method.toUpperCase()),
    ),
  ]

  const createRequest = (config: HttpRequestConfig, method: FakeRequest['method'], url: URL): FakeRequest => {
    const headers = normalizeHeaders(config.headers)
    const partialComponent = headers['x-inertia-partial-component']

    return {
      method,
      url,
      path: url.pathname,
      params: {},
      query: url.searchParams,
      data: parseData(config.data),
      headers,
      inertia: headers['x-inertia'] === 'true',
      partial: partialComponent
        ? {
            component: partialComponent,
            only: list(headers['x-inertia-partial-data']),
            except: list(headers['x-inertia-partial-except']),
          }
        : null,
      precognitive: headers['precognition'] === 'true',
      validateOnly: list(headers['precognition-validate-only']) ?? null,
      errorBag: headers['x-inertia-error-bag'] || null,
    }
  }

  const httpResponse = (status: number, data: unknown, headers: Record<string, string> = {}): HttpResponse => ({
    status,
    data: typeof data === 'string' ? data : stringifyJson(data),
    headers,
  })

  const resolveProps = async (
    props: PageProps,
    partial: PartialRequest | null,
    deferredProps: Record<string, string[]>,
    prefix = '',
  ): Promise<PageProps> => {
    const resolved: PageProps = {}

    for (const [key, value] of Object.entries(props)) {
      const path = prefix ? `${prefix}.${key}` : key

      if (partial) {
        if (!isRequested(path, partial)) {
          continue
        }
      } else if (isLazyProp(value)) {
        if (value[lazyProp] === 'defer') {
          deferredProps[value.group] = [...(deferredProps[value.group] ?? []), path]
        }

        continue
      }

      const lazyValue = isLazyProp(value) ? value.resolve() : value
      let result = await (typeof lazyValue === 'function' ? lazyValue() : lazyValue)

      if (partial && isPlainObject(result) && isNarrowedBelow(path, partial)) {
        result = await resolveProps(result, partial, deferredProps, path)
      }

      resolved[key] = result
    }

    return resolved
  }

  const renderPage = async (request: FakeRequest, result: FakePage, flash?: Page['flash']): Promise<HttpResponse> => {
    const partial = request.partial?.component === result.component ? request.partial : null
    const deferredProps: Record<string, string[]> = {}
    const props = await resolveProps(result.props ?? {}, partial, deferredProps)

    const page: Page = {
      url: request.url.pathname + request.url.search,
      version: request.headers['x-inertia-version'] ?? null,
      rescuedProps: [],
      rememberedState: {},
      ...result,
      flash: { ...result.flash, ...flash },
      props: { ...props, errors: (result.props?.errors as Page['props']['errors']) ?? {} },
      ...(Object.keys(deferredProps).length > 0 ? { deferredProps } : {}),
    }

    return httpResponse(200, stringifyJson(page), {
      'x-inertia': 'true',
      'content-type': 'application/json',
      vary: 'X-Inertia',
    })
  }

  const checkResult = (result: unknown, request: FakeRequest): FakeResult => {
    const name = `${request.method.toUpperCase()} ${request.path}`

    if (typeof result !== 'object' || result === null) {
      throw new Error(
        `The fake server route for ${name} returned ${String(result)}. ` +
          'Return a page such as { component, props }, or a response such as redirect() or json().',
      )
    }

    if (request.inertia && !isFakeResponse(result) && typeof (result as FakePage).component !== 'string') {
      throw new Error(
        `The fake server route for ${name} returned a page without a component. ` +
          "Inertia needs one, such as { component: 'Users/Index', props }.",
      )
    }

    return result as FakeResult
  }

  const runRoute = async (definition: FakeRouteDefinition, request: FakeRequest): Promise<FakeResult> => {
    if (!isFakeRoute(definition)) {
      return checkResult(typeof definition === 'function' ? await definition(request) : definition, request)
    }

    const failed = ((await definition.validate(request)) || {}) as Errors

    if (Object.keys(failed).length > 0 || request.precognitive) {
      // A Precognition request stops after validation, so the handler and its side effects never run
      return errors(failed)
    }

    return runRoute(definition.handle, request)
  }

  const respondTo = async (request: FakeRequest, result: FakeResult, chain: string[] = []): Promise<HttpResponse> => {
    if (request.precognitive) {
      if (isFakeResponse(result) && result.type === 'errors') {
        const relevant = request.validateOnly
          ? Object.fromEntries(Object.entries(result.errors).filter(([key]) => request.validateOnly!.includes(key)))
          : result.errors

        if (Object.keys(relevant).length > 0) {
          return httpResponse(422, stringifyJson({ message: 'The given data was invalid.', errors: relevant }), {
            precognition: 'true',
            'content-type': 'application/json',
          })
        }
      }

      // Passing validation stops a Precognition request before the route does anything else
      return httpResponse(204, '', { precognition: 'true', 'precognition-success': 'true' })
    }

    if (!isFakeResponse(result)) {
      return request.inertia || typeof result.component === 'string'
        ? renderPage(request, result)
        : httpResponse(200, stringifyJson(result), { 'content-type': 'application/json' })
    }

    switch (result.type) {
      case 'http':
        return httpResponse(result.status, result.data, result.headers)
      case 'location':
        return request.inertia
          ? httpResponse(409, '', { 'x-inertia-location': result.url })
          : httpResponse(302, '', { location: result.url })
      case 'redirect':
        return follow(request, result.url ?? currentPage.get().url, chain, result.flash)
      case 'errors': {
        const errors = (
          request.errorBag ? { [request.errorBag]: result.errors } : result.errors
        ) as Page['props']['errors']

        if (!request.inertia) {
          return httpResponse(422, stringifyJson({ message: 'The given data was invalid.', errors }), {
            'content-type': 'application/json',
          })
        }

        return follow(request, currentPage.get().url, chain, result.flash, errors)
      }
    }
  }

  // Browsers follow redirects transparently, so the client only ever sees the final GET response
  const follow = async (
    original: FakeRequest,
    to: string,
    chain: string[],
    flash?: Page['flash'],
    errors?: Page['props']['errors'],
  ): Promise<HttpResponse> => {
    const url = new URL(to, original.url)
    const visited =
      chain.length > 0 ? chain : [`${original.method.toUpperCase()} ${original.path}${original.url.search}`]
    const next = [...visited, `GET ${url.pathname}${url.search}`]

    if (url.origin !== original.url.origin) {
      throw new Error(
        `redirect() can't leave the app for ${url.href}, because browsers block cross-origin redirects of Inertia ` +
          `requests. Return location('${url.href}') instead, like Inertia::location().`,
      )
    }

    if (next.length - 1 > MAX_REDIRECTS) {
      throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}): ${next.join(' → ')}`)
    }

    const request: FakeRequest = {
      ...createRequest({ method: 'get', url: url.href, headers: {} }, 'get', url),
      headers: Object.fromEntries(
        Object.entries(original.headers).filter(
          ([key]) => !key.startsWith('x-inertia-partial') && key !== 'content-type',
        ),
      ),
      inertia: original.inertia,
    }

    const matched = match('get', routePath(url))
    const current = currentPage.get()
    const result: FakeResult | null = matched
      ? await runRoute(matched.route.handler, { ...request, params: matched.params })
      : current && hrefToUrl(current.url).href === url.href
        ? // Without a route for the page we came from, render it again as it is
          { ...current, props: { ...current.props } }
        : null

    log(request, result ? 200 : 404)

    if (!result) {
      return notFound(request)
    }

    if (errors && !isFakeResponse(result)) {
      return renderPage(request, { ...result, props: { ...result.props, errors } }, flash)
    }

    return isFakeResponse(result) ? respondTo(request, result, next) : renderPage(request, result, flash)
  }

  const notFound = (request: FakeRequest): HttpResponse =>
    httpResponse(
      404,
      `No route in the fake server matches ${request.method.toUpperCase()} ${
        request.url.origin === window.location.origin ? request.path : request.url.href
      }. Routes: ${[...compiled.values()].map((route) => route.key).join(', ') || 'none'}`,
      { 'content-type': 'text/plain' },
    )

  const log = (request: FakeRequest, status: number) => {
    requests.push({ ...request, status, cancelled: false })
  }

  const handle = async (config: HttpRequestConfig): Promise<HttpResponse> => {
    if (config.signal?.aborted) {
      throw new HttpCancelledError('Request was cancelled', config.url)
    }

    if (delay > 0) {
      await wait(delay, config.signal)
    }

    const method = config.method.toLowerCase() as FakeRequest['method']
    const url = hrefToUrl(config.url)

    Object.entries(config.params ?? {}).forEach(([key, value]) => url.searchParams.set(key, String(value)))

    const request = createRequest(config, method, url)
    const entry: FakeRequestLog = { ...request, status: 404, cancelled: false }

    requests.push(entry)

    // Routes describe the app's own server, so requests to other origins never match them
    if (url.origin !== window.location.origin) {
      return notFound(request)
    }

    const path = routePath(url)
    const matched = match(method, path)

    if (!matched) {
      const allowed = allowedMethods(path)

      if (allowed.length === 0) {
        return notFound(request)
      }

      entry.status = 405

      return httpResponse(
        405,
        `The ${method.toUpperCase()} method is not supported for ${request.path}. Supported methods: ${allowed.join(', ')}.`,
        { allow: allowed.join(', '), 'content-type': 'text/plain' },
      )
    }

    const routed = { ...request, params: matched.params }
    entry.params = matched.params

    try {
      const result = await untilAborted(runRoute(matched.route.handler, routed), config.signal, config.url)
      const response = await untilAborted(respondTo(routed, result), config.signal, config.url)
      entry.status =
        request.inertia &&
        !request.precognitive &&
        isFakeResponse(result) &&
        ['redirect', 'errors'].includes(result.type)
          ? ['put', 'patch', 'delete'].includes(method)
            ? 303
            : 302
          : response.status

      return response
    } catch (error) {
      if (error instanceof HttpCancelledError) {
        entry.cancelled = true
        throw error
      }

      // Like a real server, log the exception and answer with an error page, which Inertia shows in its modal
      console.error(error)
      entry.status = 500

      return httpResponse(500, `<pre>${escapeHtml(describeError(error))}</pre>`, { 'content-type': 'text/html' })
    }
  }

  const received = (key: string, { data, headers, partial }: FakeRequestFilter = {}): FakeRequestLog[] => {
    const { method, pattern } = compileRoute(key)
    const expectedHeaders = Object.entries(normalizeHeaders(headers))
    const expectedPartial = partial && [...partial].sort()

    return requests.filter(
      (request) =>
        request.method === method &&
        request.url.origin === window.location.origin &&
        pattern.test(routePath(request.url)) &&
        Object.entries(data ?? {}).every(([name, value]) => isEqual(request.data[name], value)) &&
        expectedHeaders.every(([name, value]) => request.headers[name] === value) &&
        (!expectedPartial || isEqual([...(request.partial?.only ?? [])].sort(), expectedPartial)),
    )
  }

  return {
    requests,
    route,
    received,
    async request(config) {
      const processed = await http.processRequest(config)

      try {
        const response = await handle(processed)

        if (response.status >= 400) {
          throw new HttpResponseError(`Request failed with status ${response.status}`, response, processed.url)
        }

        return await http.processResponse(response)
      } catch (error) {
        if (error instanceof HttpResponseError || error instanceof HttpCancelledError) {
          await http.processError(error)
        }

        throw error
      }
    },
  }
}
