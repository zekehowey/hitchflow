<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import type { IconName } from '#lib/icons/names.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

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

<PageHeader title={data.site.name} />
<div class="flex flex-col gap-6 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-2 text-sm">
		<span class="text-muted-foreground">Webflow site</span>
		<code class="rounded bg-muted px-1.5 py-0.5 text-xs">{data.site.webflowSiteId}</code>
		<Badge variant="secondary">{data.site.region.toUpperCase()}</Badge>
		<Badge variant="outline">Your role: {data.site.role}</Badge>
	</div>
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
