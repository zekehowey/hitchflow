<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import PresenceAvatars from './presence-avatars.svelte';

	let { title, description, actions }: { title: string; description?: string; actions?: Snippet } =
		$props();
</script>

<header class="flex h-12 shrink-0 items-center gap-2 border-b px-4">
	<Sidebar.Trigger class="-ms-1" />
	<Separator orientation="vertical" class="me-1 data-vertical:h-4 data-vertical:self-auto" />
	<h1 class="cn-font-heading truncate text-sm font-medium">{title}</h1>
	<div class="ms-auto flex items-center gap-2">
		<PresenceAvatars />
		{#if actions}{@render actions()}{/if}
	</div>
</header>
{#if description}
	<p class="px-4 pt-4 text-sm text-muted-foreground">{description}</p>
{/if}
