<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { getSite } from '#lib/remote/app.remote.js';
	import { errorMessage } from '#lib/errors.js';
	import type { IconName } from '#lib/icons/names.js';

	const site = $derived(getSite(page.params.siteId!));

	const modules: { title: string; icon: IconName; description: string; phase: string }[] = [
		{
			title: 'CMS',
			icon: 'DatabaseIcon',
			description: 'Edit, draft and publish collection items with field-level permissions.',
			phase: 'Phase 2'
		},
		{
			title: 'Approvals',
			icon: 'CheckIcon',
			description: 'Hold client edits for review, with diffs and one-click restore.',
			phase: 'Phase 3'
		},
		{
			title: 'Review',
			icon: 'MessageSquareIcon',
			description: 'Pin comments on the live site from a share link.',
			phase: 'Phase 4'
		},
		{
			title: 'Pages & SEO',
			icon: 'FileTextIcon',
			description: 'Titles, descriptions, Open Graph and schema markup.',
			phase: 'Phase 5'
		},
		{
			title: 'Assets',
			icon: 'ImageIcon',
			description: 'Upload and organise images and files.',
			phase: 'Phase 2'
		},
		{
			title: 'Forms',
			icon: 'InboxIcon',
			description: 'Browse and export form submissions.',
			phase: 'Phase 5'
		}
	];
</script>

<PageHeader title={site.current?.name ?? 'Site'} />
<div class="flex flex-col gap-6 p-4 md:p-6">
	{#if site.error}
		<p class="text-sm text-destructive">{errorMessage(site.error)}</p>
	{:else if !site.ready}
		<div class="flex gap-2">
			<Skeleton class="h-5 w-24" /><Skeleton class="h-5 w-56" /><Skeleton class="h-5 w-12" />
		</div>
	{:else}
		<div class="flex flex-wrap items-center gap-2 text-sm">
			<span class="text-muted-foreground">Webflow site</span>
			<code class="rounded bg-muted px-1.5 py-0.5 text-xs">{site.current.webflowSiteId}</code>
			<Badge variant="secondary">{site.current.region.toUpperCase()}</Badge>
			<Badge variant="outline">Your role: {site.current.role}</Badge>
		</div>
	{/if}
	<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
		{#each modules as m (m.title)}
			<Card.Root>
				<Card.Header>
					<Card.Title class="flex items-center gap-2">
						<Icon name={m.icon} class="size-4" />{m.title}
					</Card.Title>
					<Card.Description>{m.description}</Card.Description>
					<Card.Action><Badge variant="outline">{m.phase}</Badge></Card.Action>
				</Card.Header>
			</Card.Root>
		{/each}
	</div>
</div>
