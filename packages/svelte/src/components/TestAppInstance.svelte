<script lang="ts">
  import type { Page } from '@inertiajs/core'
  import { testScopes } from '@inertiajs/core'
  import { onMount, setContext } from 'svelte'
  import type { ResolvedComponent } from '../types'
  import App from './App.svelte'
  import type { InertiaTestAppProps } from './InertiaTestApp.svelte'
  import TestChildren from './TestChildren.svelte'

  const props: InertiaTestAppProps & { owner: object } = $props()

  // svelte-ignore state_referenced_locally
  const owner = props.owner

  // The scope has to exist before <App> renders, as that's when the router initializes
  // svelte-ignore state_referenced_locally
  testScopes.acquire(owner, { url: props.page?.url ?? '/', server: props.server, addressBar: props.addressBar })

  onMount(() => {
    testScopes.mount(owner)

    return () => testScopes.release(owner)
  })

  setContext('inertia:test-children', {
    get children() {
      return props.children
    },
  })

  // svelte-ignore state_referenced_locally
  const initialPage = {
    component: 'Page',
    url: '/',
    version: null,
    flash: {},
    rescuedProps: [],
    rememberedState: {},
    ...props.page,
    props: { errors: {}, ...props.page?.props },
  } as Page

  // svelte-ignore state_referenced_locally
  const testPage: ResolvedComponent | null = props.children ? { default: TestChildren } : null

  const resolveComponent = async (name: string, page?: Page): Promise<ResolvedComponent> => {
    if (testPage) {
      return testPage
    }

    if (props.resolve) {
      return props.resolve(name, page)
    }

    if (props.component && name === initialPage.component) {
      return props.component
    }

    throw new Error(`Inertia can't resolve the "${name}" page component. Pass a \`resolve\` prop to <InertiaTestApp>.`)
  }

  // Like createInertiaApp, the initial page component is resolved before the app renders
  // svelte-ignore state_referenced_locally
  let initialComponent = $state<ResolvedComponent | null>(testPage ?? props.component ?? null)

  let failure = $state<{ error: unknown } | null>(null)

  // svelte-ignore state_referenced_locally
  if (!initialComponent) {
    resolveComponent(initialPage.component, initialPage).then(
      (component) => (initialComponent = component),
      (error) => (failure = { error }),
    )
  }

  // Thrown while rendering, so a <svelte:boundary> sees a page component that failed to load
  const rethrow = (error: unknown): never => {
    throw error
  }
</script>

{#if failure}
  {rethrow(failure.error)}
{:else if initialComponent}
  <App {initialPage} {initialComponent} {resolveComponent} defaultLayout={props.defaultLayout} serverRendered={false} />
{/if}
