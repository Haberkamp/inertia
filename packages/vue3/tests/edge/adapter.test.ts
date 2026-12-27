// Edge cases for <InertiaTestApp> most likely to differ between adapters.
import { Head, router } from '@inertiajs/vue3'
import { createFakeServer, InertiaTestApp } from '@inertiajs/vue3/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, onErrorCaptured, ref } from 'vue'
import { cleanup, render } from '../render'

const unhandled: unknown[] = []
window.addEventListener('unhandledrejection', (event) => unhandled.push(event.reason))
afterEach(() => cleanup())

const text = (el: HTMLElement) => el.textContent ?? ''
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const Title = defineComponent({ props: { title: String }, setup: (props) => () => h('h1', props.title) })

describe('vue adapter edge cases', () => {
  it('shows a new page when the page prop changes', async () => {
    const title = ref('one')
    const app = render(() =>
      h(InertiaTestApp, { page: { component: 'Title', props: { title: title.value } }, resolve: () => Title }),
    )
    await vi.waitFor(() => expect(text(app.container)).toBe('one'))
    title.value = 'two'
    await vi.waitFor(() => expect(text(app.container)).toBe('two'))
  })

  it('unmounts mid-request and the next app starts clean', async () => {
    unhandled.length = 0
    const server = createFakeServer({ 'GET /slow': { component: 'Title', props: { title: 'slow' } } }, { delay: 50 })
    const a = render(() =>
      h(InertiaTestApp, { page: { component: 'Title', props: { title: 'home' } }, resolve: () => Title, server }),
    )
    await vi.waitFor(() => expect(text(a.container)).toBe('home'))
    router.visit('/slow')
    a.unmount()
    await sleep(100)
    const b = render(() =>
      h(InertiaTestApp, { page: { component: 'Title', url: '/b', props: { title: 'b' } }, resolve: () => Title }),
    )
    await vi.waitFor(() => expect(text(b.container)).toBe('b'))
    await sleep(80)
    expect(text(b.container)).toBe('b')
    expect(unhandled).toEqual([])
  })

  it('renders 100 apps back to back', async () => {
    for (let i = 0; i < 100; i++) {
      const app = render(() =>
        h(InertiaTestApp, {
          page: { component: 'Title', url: `/p/${i}`, props: { title: `p${i}` } },
          resolve: () => Title,
        }),
      )
      await vi.waitFor(() => expect(text(app.container)).toBe(`p${i}`))
      app.unmount()
    }
  })

  it('surfaces a resolver that rejects', async () => {
    unhandled.length = 0
    const captured: unknown[] = []
    const Catch = defineComponent({
      setup(_, { slots }) {
        onErrorCaptured((error) => {
          captured.push(error)
          return false
        })
        return () => slots.default?.()
      },
    })
    render(() =>
      h(Catch, () =>
        h(InertiaTestApp, { page: { component: 'X' }, resolve: () => Promise.reject(new Error('no such page')) }),
      ),
    )
    await sleep(50)
    expect(captured.map(String).join()).toContain('no such page')
  })

  it('restores document.title after unmount', async () => {
    const original = document.title
    const Titled = defineComponent({ setup: () => () => [h(Head, { title: 'Dashboard' }), h('p', 'x')] })
    const app = render(() => h(InertiaTestApp, { page: { component: 'T' }, component: Titled }))
    await vi.waitFor(() => expect(document.title).toBe('Dashboard'))
    app.unmount()
    await sleep(20)
    expect(document.title).toBe(original)
  })
})
