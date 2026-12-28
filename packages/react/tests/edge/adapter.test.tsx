// Edge cases for <InertiaTestApp> and the hooks running inside it.
import {
  Deferred,
  Head,
  Link,
  router,
  useForm,
  useHttp,
  usePage,
  usePoll,
  useRemember,
  WhenVisible,
} from '@inertiajs/react'
import { createFakeServer, defer, errors, InertiaTestApp, json, redirect, withInertia } from '@inertiajs/react/testing'
import { Component, ReactNode, StrictMode, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '../render'

const unhandled: unknown[] = []
window.addEventListener('unhandledrejection', (event) => unhandled.push(event.reason))
const consoleErrors: unknown[][] = []
const originalError = console.error
console.error = (...args: unknown[]) => {
  consoleErrors.push(args)
  originalError(...args)
}

afterEach(async () => {
  cleanup()
  await new Promise((resolve) => setTimeout(resolve, 5))
  document.querySelectorAll('dialog, iframe').forEach((element) => element.remove())
})

const text = (el: HTMLElement) => el.textContent ?? ''
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? `caught: ${this.state.error.message}` : this.props.children
  }
}

const Title = ({ title }: { title: string }) => <h1>{title}</h1>

describe('mounting and unmounting', () => {
  it('unmounts while a visit is in flight without errors, and the next app starts clean', async () => {
    unhandled.length = 0
    consoleErrors.length = 0
    const server = createFakeServer({ 'GET /slow': { component: 'Title', props: { title: 'slow' } } }, { delay: 50 })
    const app = render(
      <InertiaTestApp
        page={{ component: 'Title', url: '/', props: { title: 'home' } }}
        resolve={() => Title}
        server={server}
      />,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('home'))
    router.visit('/slow')
    app.unmount()
    await sleep(100)

    const next = render(
      <InertiaTestApp page={{ component: 'Title', url: '/next', props: { title: 'next' } }} resolve={() => Title} />,
    )
    await vi.waitFor(() => expect(text(next.container)).toBe('next'))
    await sleep(80)
    expect(text(next.container)).toBe('next')
    expect(unhandled).toEqual([])
    expect(consoleErrors).toEqual([])
  })

  it('renders 100 apps back to back, each with its own page', async () => {
    for (let i = 0; i < 100; i++) {
      const app = render(
        <InertiaTestApp
          page={{ component: 'Title', url: `/p/${i}`, props: { title: `p${i}` } }}
          resolve={() => Title}
        />,
      )
      await vi.waitFor(() => expect(text(app.container)).toBe(`p${i}`))
      app.unmount()
    }
  })

  it('remounts synchronously without waiting a tick between apps', async () => {
    const a = render(
      <InertiaTestApp page={{ component: 'Title', url: '/a', props: { title: 'a' } }} resolve={() => Title} />,
    )
    a.unmount()
    const b = render(
      <InertiaTestApp page={{ component: 'Title', url: '/b', props: { title: 'b' } }} resolve={() => Title} />,
    )
    await vi.waitFor(() => expect(text(b.container)).toBe('b'))
    await sleep(20)
    expect(text(b.container)).toBe('b')
  })

  it('refuses a second app while the first is mounted, with a clear message', async () => {
    render(<InertiaTestApp page={{ component: 'Title', props: { title: 'a' } }} resolve={() => Title} />)
    const second = render(
      <Boundary>
        <InertiaTestApp page={{ component: 'Title', props: { title: 'b' } }} resolve={() => Title} />
      </Boundary>,
    )
    await vi.waitFor(() => expect(text(second.container)).toMatch(/caught: .*already active/))
  })

  it('takes over from an app it replaces in the same render, like a decorator keyed by its story', async () => {
    const first = createFakeServer({ 'GET /x': { component: 'Title', props: { title: 'first' } } })
    const second = createFakeServer({ 'GET /x': { component: 'Title', props: { title: 'second' } } })
    const page = { component: 'Title', url: '/', props: { title: 'home' } }
    const app = render(
      <Boundary>
        <InertiaTestApp key="a" page={page} resolve={() => Title} server={first} />
      </Boundary>,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('home'))

    app.rerender(
      <Boundary>
        <InertiaTestApp key="b" page={page} resolve={() => Title} server={second} />
      </Boundary>,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('home'))
    router.visit('/x')

    await vi.waitFor(() => expect(text(app.container)).toBe('second'))
    expect(first.requests).toEqual([])
  })

  it('shows a new page when rerendered with different page props', async () => {
    const app = render(<InertiaTestApp page={{ component: 'Title', props: { title: 'one' } }} resolve={() => Title} />)
    await vi.waitFor(() => expect(text(app.container)).toBe('one'))
    app.rerender(<InertiaTestApp page={{ component: 'Title', props: { title: 'two' } }} resolve={() => Title} />)
    await vi.waitFor(() => expect(text(app.container)).toBe('two'))
  })

  it('switches to a new server when rerendered with one', async () => {
    const first = createFakeServer({ 'GET /x': { component: 'Title', props: { title: 'first' } } })
    const second = createFakeServer({ 'GET /x': { component: 'Title', props: { title: 'second' } } })
    const page = { component: 'Title', url: '/', props: { title: 'home' } }
    const app = render(<InertiaTestApp page={page} resolve={() => Title} server={first} />)
    app.rerender(<InertiaTestApp page={page} resolve={() => Title} server={second} />)
    await sleep(10)
    router.visit('/x')
    await vi.waitFor(() => expect(text(app.container)).toBe('second'))
  })

  it('keeps working in Strict Mode across navigation and forms', async () => {
    const server = createFakeServer({
      'GET /form': { component: 'Form' },
      'POST /form': errors({ name: 'Required' }),
    })
    const pages: any = { Title, Form }
    const app = render(
      <StrictMode>
        <InertiaTestApp
          page={{ component: 'Title', url: '/', props: { title: 'home' } }}
          resolve={(n) => pages[n]}
          server={server}
        />
      </StrictMode>,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('home'))
    router.visit('/form')
    await vi.waitFor(() => expect(app.container.querySelector('button')).not.toBeNull())
    app.container.querySelector('button')!.click()
    await vi.waitFor(() => expect(text(app.container)).toContain('Required'))
    expect(server.requests.filter((r) => r.method === 'post')).toHaveLength(1)
  })

  it('renders a page whose component resolves asynchronously', async () => {
    const app = render(
      <InertiaTestApp
        page={{ component: 'Title', props: { title: 'lazy' } }}
        resolve={async () => {
          await sleep(20)
          return { default: Title }
        }}
      />,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('lazy'))
  })

  it('surfaces a resolver that rejects instead of rendering nothing forever', async () => {
    unhandled.length = 0
    const app = render(
      <Boundary>
        <InertiaTestApp page={{ component: 'Missing' }} resolve={() => Promise.reject(new Error('no such page'))} />
      </Boundary>,
    )
    await sleep(50)
    expect(text(app.container) + unhandled.map(String).join()).toContain('no such page')
    expect(text(app.container)).toContain('caught')
  })

  it('names the missing component when navigating without a resolver', async () => {
    const server = createFakeServer({ 'GET /other': { component: 'Other' } })
    const app = render(
      <Boundary>
        <InertiaTestApp page={{ component: 'Title', props: { title: 'home' } }} component={Title} server={server} />
      </Boundary>,
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('home'))
    unhandled.length = 0
    router.visit('/other')
    await sleep(50)
    expect(unhandled.map(String).join() + text(app.container)).toContain('"Other"')
  })

  it('releases the scope when the page component throws', async () => {
    const Bad = () => {
      throw new Error('render failed')
    }
    const bad = render(
      <Boundary>
        <InertiaTestApp page={{ component: 'Bad' }} component={Bad} />
      </Boundary>,
    )
    await vi.waitFor(() => expect(text(bad.container)).toContain('render failed'))
    bad.unmount()
    const good = render(<InertiaTestApp page={{ component: 'Title', props: { title: 'ok' } }} resolve={() => Title} />)
    await vi.waitFor(() => expect(text(good.container)).toBe('ok'))
  })

  it('does not keep memory after 300 mounts', async () => {
    const gc = (window as any).gc as undefined | (() => void)
    const heap = () => (performance as any).memory?.usedJSHeapSize as number
    const Big = ({ rows }: { rows: string[] }) => (
      <ul>
        {rows.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
    )
    const cycle = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const server = createFakeServer({
          'GET /x': { component: 'Big', props: { rows: Array(200).fill('x'.repeat(50)) } },
        })
        const app = render(
          <InertiaTestApp page={{ component: 'Big', props: { rows: ['a'] } }} resolve={() => Big} server={server} />,
        )
        await vi.waitFor(() => expect(app.container.querySelector('li')).not.toBeNull())
        router.visit('/x')
        await vi.waitFor(() => expect(app.container.querySelectorAll('li').length).toBe(200))
        app.unmount()
      }
    }
    await cycle(30)
    await sleep(20)
    gc?.()
    const before = heap()
    await cycle(300)
    await sleep(20)
    gc?.()
    const after = heap()
    expect(gc, 'needs --js-flags=--expose-gc').toBeDefined()
    expect(after - before).toBeLessThan(4 * 1024 * 1024)
  }, 60_000)
})

function Form() {
  const form = useForm({ name: '' })
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        form.post('/form')
      }}
    >
      <button>save</button>
      <span>{form.errors.name}</span>
      <span>{form.processing ? 'processing' : 'idle'}</span>
      <span>{form.wasSuccessful ? 'success' : ''}</span>
    </form>
  )
}

describe('forms', () => {
  const Create = () => {
    const form = useForm({ name: 'x', avatar: null as File | null })
    return (
      <div>
        <button onClick={() => form.post('/users', { onSuccess: () => form.reset() })}>save</button>
        <button onClick={() => form.cancel()}>cancel</button>
        <button
          onClick={() => {
            form.transform((d) => ({ ...d, name: d.name.toUpperCase() }))
            form.post('/users')
          }}
        >
          shout
        </button>
        <span data-testid="state">{form.processing ? 'processing' : 'idle'}</span>
        <span data-testid="success">{form.wasSuccessful ? 'success' : 'no'}</span>
        <span data-testid="name">{form.data.name}</span>
        <span data-testid="error">{form.errors.name}</span>
      </div>
    )
  }
  const get = (el: HTMLElement, id: string) => el.querySelector(`[data-testid="${id}"]`)!.textContent
  const click = (el: HTMLElement, label: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent === label)!.click()

  const mount = (
    server = createFakeServer(
      { 'POST /users': redirect('/users/create'), 'GET /users/create': { component: 'Create' } },
      { delay: 300 },
    ),
  ) => {
    const app = render(
      <InertiaTestApp page={{ component: 'Create', url: '/users/create' }} resolve={() => Create} server={server} />,
    )
    return { app, server }
  }

  it('shows processing during a delayed submit and success after it', async () => {
    const { app } = mount()
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    click(app.container, 'save')
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('processing'))
    await vi.waitFor(() => expect(get(app.container, 'success')).toBe('success'))
    expect(get(app.container, 'state')).toBe('idle')
  })

  it('cancels a submit in flight and leaves the page alone', async () => {
    const { app, server } = mount()
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    click(app.container, 'save')
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('processing'))
    click(app.container, 'cancel')
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    await sleep(80)
    expect(get(app.container, 'success')).toBe('no')
    expect(server.requests.filter((r) => r.path === '/users/create')).toHaveLength(0)
  })

  it('sends transformed data', async () => {
    const { app, server } = mount()
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    click(app.container, 'shout')
    await vi.waitFor(() => expect(server.requests[0]?.data).toMatchObject({ name: 'X' }))
  })

  it('ignores a double click while a submit is processing', async () => {
    const { app, server } = mount()
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    click(app.container, 'save')
    click(app.container, 'save')
    await vi.waitFor(() => expect(get(app.container, 'success')).toBe('success'))
    expect(get(app.container, 'state')).toBe('idle')
  })

  it('keeps entered data and shows errors after a failed submit', async () => {
    const server = createFakeServer({
      'POST /users': errors({ name: 'Taken' }),
      'GET /users/create': { component: 'Create' },
    })
    const { app } = mount(server)
    await vi.waitFor(() => expect(get(app.container, 'state')).toBe('idle'))
    click(app.container, 'save')
    await vi.waitFor(() => expect(get(app.container, 'error')).toBe('Taken'))
    expect(get(app.container, 'name')).toBe('x')
  })
})

describe('hooks and components', () => {
  it('restores useRemember state when going back', async () => {
    const Draft = () => {
      const [draft, setDraft] = useRemember('', 'draft')
      return (
        <div>
          <span>draft:{draft}</span>
          <button onClick={() => setDraft('written')}>write</button>
          <Link href="/next">next</Link>
        </div>
      )
    }
    const server = createFakeServer({ 'GET /next': { component: 'Title', props: { title: 'next' } } })
    const pages: any = { Draft, Title }
    let scopeHistory: any
    const app = render(
      <InertiaTestApp page={{ component: 'Draft', url: '/draft' }} resolve={(n) => pages[n]} server={server} />,
    )
    await vi.waitFor(() => expect(app.container.querySelector('button')).not.toBeNull())
    app.container.querySelector('button')!.click()
    await vi.waitFor(() => expect(text(app.container)).toContain('draft:written'))
    app.container.querySelector('a')!.click()
    await vi.waitFor(() => expect(text(app.container)).toBe('next'))
    const { activeTestScope } = await import('@inertiajs/core')
    scopeHistory = activeTestScope()!.history
    scopeHistory.back()
    await vi.waitFor(() => expect(text(app.container)).toContain('draft:written'))
  })

  it('posts with a Link that uses method post', async () => {
    const server = createFakeServer({
      'POST /logout': redirect('/login'),
      'GET /login': { component: 'Title', props: { title: 'login' } },
    })
    const Nav = () => (
      <Link href="/logout" method="post" as="button" data={{ all: true }}>
        logout
      </Link>
    )
    const pages: any = { Nav, Title }
    const app = render(<InertiaTestApp page={{ component: 'Nav' }} resolve={(n) => pages[n]} server={server} />)
    await vi.waitFor(() => expect(app.container.querySelector('button')).not.toBeNull())
    app.container.querySelector('button')!.click()
    await vi.waitFor(() => expect(text(app.container)).toBe('login'))
    expect(server.requests[0]).toMatchObject({ method: 'post', path: '/logout', data: { all: true } })
  })

  it('prefetches a Link on hover and reuses the response on click', async () => {
    const server = createFakeServer({ 'GET /fast': { component: 'Title', props: { title: 'fast' } } })
    const Nav = () => (
      <Link href="/fast" prefetch="hover">
        fast
      </Link>
    )
    const pages: any = { Nav, Title }
    const app = render(<InertiaTestApp page={{ component: 'Nav' }} resolve={(n) => pages[n]} server={server} />)
    await vi.waitFor(() => expect(app.container.querySelector('a')).not.toBeNull())
    const a = app.container.querySelector('a')!
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    await sleep(150)
    expect(server.requests).toHaveLength(1)
    a.click()
    await vi.waitFor(() => expect(text(app.container)).toBe('fast'))
    expect(server.requests).toHaveLength(1)
  })

  it('stops usePoll when the app unmounts', async () => {
    const server = createFakeServer({ 'GET /': { component: 'Polling' } })
    const Polling = () => {
      usePoll(20)
      return <p>polling</p>
    }
    const app = render(
      <InertiaTestApp page={{ component: 'Polling', url: '/' }} resolve={() => Polling} server={server} />,
    )
    await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(1))
    app.unmount()
    const count = server.requests.length
    await sleep(100)
    expect(server.requests.length).toBe(count)
  })

  it('shows the Deferred fallback, then the loaded prop', async () => {
    const server = createFakeServer(
      { 'GET /d': { component: 'D', props: { stats: defer(() => ({ n: 7 })) } } },
      { delay: 30 },
    )
    const Stats = () => <p>n={(usePage().props.stats as any).n}</p>
    const D = () => (
      <Deferred data="stats" fallback={<p>loading</p>}>
        <Stats />
      </Deferred>
    )
    const pages: any = { D, Title }
    const app = render(
      <InertiaTestApp
        page={{ component: 'Title', props: { title: 'home' } }}
        resolve={(n) => pages[n]}
        server={server}
      />,
    )
    router.visit('/d')
    await vi.waitFor(() => expect(text(app.container)).toBe('loading'))
    await vi.waitFor(() => expect(text(app.container)).toBe('n=7'))
  })

  it('loads WhenVisible data once it scrolls into view', async () => {
    const server = createFakeServer({ 'GET /w': { component: 'W', props: { more: () => 'loaded' } } })
    const W = () => (
      <div>
        <div style={{ height: 3000 }} />
        <WhenVisible data="more" fallback={<span>waiting</span>}>
          <span>{String(usePage().props.more)}</span>
        </WhenVisible>
      </div>
    )
    const app = render(<InertiaTestApp page={{ component: 'W', url: '/w' }} resolve={() => W} server={server} />)
    await vi.waitFor(() => expect(text(app.container)).toContain('waiting'))
    expect(server.requests).toHaveLength(0)
    app.container.querySelector('span')!.scrollIntoView()
    await vi.waitFor(() => expect(text(app.container)).toContain('loaded'))
  })

  it('answers useHttp with JSON and validation errors', async () => {
    const server = createFakeServer({
      'GET /api/search': ({ query }) => json({ hits: [query.get('q')] }),
      'POST /api/save': errors({ q: 'Bad' }),
    })
    const Search = () => {
      const h = useHttp<{ q: string }, { hits: string[] }>({ q: 'shoes' })
      return (
        <div>
          <button onClick={() => h.get('/api/search')}>search</button>
          <button onClick={() => h.post('/api/save').catch(() => {})}>save</button>
          <span>{h.response?.hits.join()}</span>
          <span>{h.errors.q}</span>
        </div>
      )
    }
    const app = render(<InertiaTestApp page={{ component: 'S' }} component={Search} server={server} />)
    await vi.waitFor(() => expect(app.container.querySelector('button')).not.toBeNull())
    app.container.querySelectorAll('button')[0].click()
    await vi.waitFor(() => expect(text(app.container)).toContain('shoes'))
    app.container.querySelectorAll('button')[1].click()
    await vi.waitFor(() => expect(text(app.container)).toContain('Bad'))
  })

  it('restores document.title after the app unmounts', async () => {
    const original = document.title
    const Titled = () => (
      <>
        <Head title="Dashboard" />
        <p>x</p>
      </>
    )
    const app = render(
      <InertiaTestApp page={{ component: 'T' }} component={Titled} titleCallback={(t) => `${t} - App`} />,
    )
    await vi.waitFor(() => expect(document.title).toBe('Dashboard - App'))
    app.unmount()
    await sleep(20)
    expect(document.title).toBe(original)
  })

  it('keeps a persistent layout mounted across navigations', async () => {
    let layoutMounts = 0
    // A function declaration: upstream treats a one-argument arrow function as a layout resolver
    function Layout({ children }: { children: ReactNode }) {
      useState(() => layoutMounts++)
      return <main>{children}</main>
    }
    const A = () => <Link href="/b">to b</Link>
    const B = () => <p>on b</p>
    ;(A as any).layout = Layout
    ;(B as any).layout = Layout
    const server = createFakeServer({ 'GET /b': { component: 'B' } })
    const pages: any = { A, B }
    const app = render(<InertiaTestApp page={{ component: 'A' }} resolve={(n) => pages[n]} server={server} />)
    await vi.waitFor(() => expect(app.container.querySelector('a')).not.toBeNull())
    app.container.querySelector('a')!.click()
    await vi.waitFor(() => expect(text(app.container)).toBe('on b'))
    expect(layoutMounts).toBe(1)
  })

  it('keeps the real URL while usePage reports the in-memory one', async () => {
    const href = window.location.href
    const Url = () => <p>{usePage().url}</p>
    const server = createFakeServer({ 'GET /deep/:x': { component: 'Url' } })
    const app = render(
      <InertiaTestApp page={{ component: 'Url', url: '/start' }} component={Url} resolve={() => Url} server={server} />,
    )
    router.visit('/deep/1?y=2')
    await vi.waitFor(() => expect(text(app.container)).toBe('/deep/1?y=2'))
    expect(window.location.href).toBe(href)
  })
})

describe('Storybook decorator', () => {
  const Story = () => {
    const page = usePage<any>()
    return <p>{[page.component, page.url, page.props.auth?.user, page.props.title].join('|')}</p>
  }

  it('merges default page props with story props', async () => {
    const decorator = withInertia({ page: { url: '/default', props: { auth: { user: 'taylor' } } } })
    const app = render(
      decorator(Story, { parameters: { inertia: { page: { component: 'X', props: { title: 't' } } } } }),
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('X|/default|taylor|t'))
  })

  it('renders a story without parameters', async () => {
    const decorator = withInertia()
    const app = render(decorator(Story, {}))
    await vi.waitFor(() => expect(text(app.container)).toBe('Page|/||'))
  })

  it('deep merges nested shared props, so a story can override one field', async () => {
    const decorator = withInertia({ page: { props: { auth: { user: 'taylor', role: 'admin' } } } })
    const Role = () => <p>{(usePage<any>().props.auth as any).role}</p>
    const app = render(decorator(Role, { parameters: { inertia: { page: { props: { auth: { user: 'jess' } } } } } }))
    await vi.waitFor(() => expect(text(app.container)).toBe('admin'))
  })

  it('isolates two stories rendered one after another', async () => {
    const decorator = withInertia()
    const Counter = () => {
      const [n, setN] = useRemember(0, 'n')
      return <button onClick={() => setN(n + 1)}>{n}</button>
    }
    const first = render(decorator(Counter, {}))
    await vi.waitFor(() => expect(first.container.querySelector('button')).not.toBeNull())
    first.container.querySelector('button')!.click()
    await vi.waitFor(() => expect(text(first.container)).toBe('1'))
    first.unmount()
    const second = render(decorator(Counter, {}))
    await vi.waitFor(() => expect(text(second.container)).toBe('0'))
  })
})
