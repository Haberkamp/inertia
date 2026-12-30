<script module lang="ts">
  import type { HttpClient, Page, PageProps, TestPage } from '@inertiajs/core'
  import type { Snippet } from 'svelte'
  import type { ResolvedComponent } from '../types'

  export interface InertiaTestAppProps<SharedProps extends PageProps = PageProps> {
    /**
     * The page the app starts on. Anything left out gets a sensible default,
     * and `url` decides where the in-memory history starts.
     */
    page?: TestPage<SharedProps>
    /** The component to render for the initial page. Defaults to resolving `page.component`. */
    component?: ResolvedComponent
    /** Resolves page components by name, needed when the app navigates to other pages. */
    resolve?: (name: string, page?: Page) => ResolvedComponent | Promise<ResolvedComponent>
    /**
     * Answers the app's requests, usually a fake server from `createFakeServer()`.
     * Without one, requests go to the network as usual.
     */
    server?: HttpClient
    /**
     * Shows the app's URL in the browser's address bar while it's mounted, for code that reads
     * `window.location`. See `TestScopeOptions.addressBar`.
     */
    addressBar?: boolean
    defaultLayout?: (name: string, page: Page) => unknown
    /** Rendered instead of the page component, for stories and tests of a single component. */
    children?: Snippet
  }
</script>

<script lang="ts">
  import { testScopes } from '@inertiajs/core'
  import { isEqual } from 'es-toolkit'
  import TestAppInstance from './TestAppInstance.svelte'

  const props: InertiaTestAppProps = $props()

  // Plain variables, not state: they only remember which app is on screen
  // svelte-ignore state_referenced_locally
  let current = { key: 0, owner: {}, page: props.page, server: props.server }

  // Another page or server means another app. The old scope is released first to make way for it.
  const instance = $derived.by(() => {
    const { page, server } = props

    if (current.server !== server || !isEqual($state.snapshot(current.page), $state.snapshot(page))) {
      testScopes.release(current.owner)
      current = { key: current.key + 1, owner: {}, page, server }
    }

    return current
  })
</script>

{#key instance.key}
  <TestAppInstance {...props} owner={instance.owner} />
{/key}
