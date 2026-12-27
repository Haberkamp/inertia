<script lang="ts">
  import { InertiaTestApp } from '@inertiajs/svelte/testing'
  import type { Component } from 'svelte'
  import Title from './Title.svelte'

  let title = $state('one')
</script>

<button onclick={() => (title = 'two')}>change</button>
<InertiaTestApp page={{ component: 'Title', props: { title } }} resolve={() => ({ default: Title as Component })} />
