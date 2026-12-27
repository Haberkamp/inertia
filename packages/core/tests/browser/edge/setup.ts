// Shared helpers for the edge-case tests.
import { afterEach } from 'vitest'
import { router } from '../../../src'
import { createTestScope, type FakeServer, type TestScope } from '../../../src/testing'
import type { Page, VisitOptions } from '../../../src/types'
import { boot, flush, makePage } from '../helpers'

export let scope: TestScope | null = null

export const start = (server: FakeServer | undefined, initialPage: Partial<Page> = {}) => {
  const page = makePage({ component: 'Home', url: '/', ...initialPage })
  scope = createTestScope({ url: page.url, server })

  return boot(page)
}

afterEach(() => {
  scope?.dispose()
  scope = null
  document.querySelectorAll('dialog, iframe').forEach((element) => element.remove())
})

type Outcome = { finished: boolean; success: Page | null; error: unknown; httpException: unknown; cancelled: boolean }

/** Visits and resolves once Inertia reports the visit finished, recording how it ended. */
export const visit = (url: string, options: VisitOptions = {}): Promise<Outcome> =>
  new Promise((resolve) => {
    const outcome: Outcome = { finished: false, success: null, error: null, httpException: null, cancelled: false }

    router.visit(url, {
      ...options,
      onSuccess: (page) => {
        outcome.success = page
        options.onSuccess?.(page)
      },
      onError: (errors) => {
        outcome.error = errors
        options.onError?.(errors)
      },
      onHttpException: (response) => {
        outcome.httpException = response
        return false
      },
      onCancel: () => {
        outcome.cancelled = true
      },
      onFinish: () => {
        outcome.finished = true
        resolve(outcome)
      },
    })
  })

/** Rejects when the promise takes longer than `ms`, so a hang shows up as a clear failure. */
export const within = <T>(promise: Promise<T>, ms = 1500, what = 'operation'): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} did not finish within ${ms}ms`)), ms)),
  ])

export { flush, makePage }

export const origin = window.location.origin
