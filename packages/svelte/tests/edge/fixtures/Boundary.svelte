<script lang="ts">
  import { InertiaTestApp } from '@inertiajs/svelte/testing'
</script>

<svelte:boundary>
  <InertiaTestApp page={{ component: 'X' }} resolve={() => Promise.reject(new Error('no such page'))} />
  {#snippet failed(error)}
    <p>caught: {(error as Error).message}</p>
  {/snippet}
</svelte:boundary>
