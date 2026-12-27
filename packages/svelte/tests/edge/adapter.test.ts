// Edge cases for <InertiaTestApp> most likely to differ between adapters.
import { router } from '@inertiajs/svelte'
import { createFakeServer, InertiaTestApp } from '@inertiajs/svelte/testing'
import { flushSync, mount, unmount, type Component } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Boundary from './fixtures/Boundary.svelte'
import Rerender from './fixtures/Rerender.svelte'
import Title from './fixtures/Title.svelte'

const unhandled: unknown[] = []
window.addEventListener('unhandledrejection', (event) => unhandled.push(event.reason))

const mounted = new Set<Record<string, any>>()

const render = <Props extends Record<string, any>>(component: Component<Props>, props: Props) => {
  const container = document.createElement('div')
  document.body.append(container)
  const instance = mount(component, { target: container, props })
  flushSync()
  mounted.add(instance)

  return {
    container,
    unmount: () => {
      mounted.delete(instance)
      unmount(instance)
      container.remove()
    },
  }
}

afterEach(() => {
  mounted.forEach((instance) => unmount(instance))
  mounted.clear()
  document.body.innerHTML = ''
})

const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('svelte adapter edge cases', () => {
  it('shows a new page when the page prop changes', async () => {
    const app = render(Rerender, {})
    await vi.waitFor(() => expect(text(app.container)).toBe('change one'))
    app.container.querySelector('button')!.click()
    await vi.waitFor(() => expect(text(app.container)).toBe('change two'))
  })

  it('unmounts mid-request and the next app starts clean', async () => {
    unhandled.length = 0
    const server = createFakeServer({ 'GET /slow': { component: 'Title', props: { title: 'slow' } } }, { delay: 50 })
    const a = render(InertiaTestApp, {
      page: { component: 'Title', props: { title: 'home' } },
      resolve: () => ({ default: Title as Component }),
      server,
    })
    await vi.waitFor(() => expect(text(a.container)).toBe('home'))
    router.visit('/slow')
    a.unmount()
    await sleep(100)
    const b = render(InertiaTestApp, {
      page: { component: 'Title', url: '/b', props: { title: 'b' } },
      resolve: () => ({ default: Title as Component }),
    })
    await vi.waitFor(() => expect(text(b.container)).toBe('b'))
    await sleep(80)
    expect(text(b.container)).toBe('b')
    expect(unhandled).toEqual([])
  })

  it('renders 100 apps back to back', async () => {
    for (let i = 0; i < 100; i++) {
      const app = render(InertiaTestApp, {
        page: { component: 'Title', url: `/p/${i}`, props: { title: `p${i}` } },
        resolve: () => ({ default: Title as Component }),
      })
      await vi.waitFor(() => expect(text(app.container)).toBe(`p${i}`))
      app.unmount()
    }
  })

  it('surfaces a resolver that rejects to an error boundary', async () => {
    const app = render(Boundary, {})
    await vi.waitFor(() => expect(text(app.container)).toBe('caught: no such page'))
  })
})
