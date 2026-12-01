<script lang="ts">
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { isAdminRole } from '#lib/access.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const sites = getMySites();

	// Open the first site as soon as the list arrives.
	$effect(() => {
		const first = sites.current?.[0];
		if (first) void goto(`/s/${first.id}`, { replaceState: true });
	});
</script>

<PageHeader title="Welcome" />
<div class="flex flex-1 items-center justify-center p-6">
	{#if !sites.ready || sites.current?.length}
		<div class="flex w-full max-w-sm flex-col items-center gap-3">
			<Skeleton class="size-10 rounded-lg" />
			<Skeleton class="h-4 w-48" />
			<Skeleton class="h-3 w-64" />
		</div>
	{:else}
		<Empty.Root>
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="GlobeIcon" /></Empty.Media>
				{#if isAdminRole(data.user.role)}
					<Empty.Title>Connect your first Webflow site</Empty.Title>
					<Empty.Description>
						Paste a Webflow site API token to start managing that site here.
					</Empty.Description>
				{:else}
					<Empty.Title>No sites yet</Empty.Title>
					<Empty.Description>
						You haven't been added to any sites. Ask whoever invited you to give you access.
					</Empty.Description>
				{/if}
			</Empty.Header>
			{#if isAdminRole(data.user.role)}
				<Empty.Content>
					<Button href="/sites"><Icon name="PlusIcon" />Connect a site</Button>
				</Empty.Content>
			{/if}
		</Empty.Root>
	{/if}
</div>
