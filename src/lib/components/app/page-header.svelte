<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
	import PresenceAvatars from './presence-avatars.svelte';
	import NotificationsBell from './notifications-bell.svelte';

	let {
		title,
		description,
		actions,
		crumbs = []
	}: {
		title: string;
		description?: string;
		actions?: Snippet;
		/** Parent pages, shown before the title as a breadcrumb trail. */
		crumbs?: { label: string; href: string }[];
	} = $props();
</script>

<header class="flex h-12 shrink-0 items-center gap-2 border-b px-4">
	<Sidebar.Trigger class="-ms-1" />
	<Separator orientation="vertical" class="me-1 data-vertical:h-4 data-vertical:self-auto" />
	{#if crumbs.length}
		<Breadcrumb.Root class="min-w-0">
			<Breadcrumb.List class="flex-nowrap">
				{#each crumbs as crumb (crumb.href)}
					<Breadcrumb.Item class="hidden min-w-0 sm:inline-flex">
						<Breadcrumb.Link href={crumb.href} class="truncate">{crumb.label}</Breadcrumb.Link>
					</Breadcrumb.Item>
					<Breadcrumb.Separator class="hidden sm:block" />
				{/each}
				<Breadcrumb.Item class="min-w-0">
					<h1 class="cn-font-heading truncate text-sm font-medium text-foreground">{title}</h1>
				</Breadcrumb.Item>
			</Breadcrumb.List>
		</Breadcrumb.Root>
	{:else}
		<h1 class="cn-font-heading truncate text-sm font-medium">{title}</h1>
	{/if}
	<div class="ms-auto flex items-center gap-2">
		<PresenceAvatars />
		<NotificationsBell />
		{#if actions}{@render actions()}{/if}
	</div>
</header>
{#if description}
	<p class="px-4 pt-4 text-sm text-muted-foreground">{description}</p>
{/if}
