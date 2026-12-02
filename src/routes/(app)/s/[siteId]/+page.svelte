<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { getMySites, getSite } from '#lib/remote/app.remote.js';
	import { errorMessage } from '#lib/errors.js';
	import type { IconName } from '#lib/icons/names.js';

	const site = $derived(getSite(page.params.siteId!));

	// The overview reads the site's languages, shop, analytics and plan afresh; when the sidebar's copy
	// is older (a shop switched on in Webflow, say), bring it up to date.
	const mySites = getMySites();
	$effect(() => {
		const fresh = site.current;
		const listed = mySites.current?.find((s) => s.id === fresh?.id);
		if (!fresh || !listed) return;
		const same =
			fresh.languages === listed.languages &&
			JSON.stringify(fresh.shop ?? null) === JSON.stringify(listed.shop ?? null) &&
			JSON.stringify(fresh.analytics ?? null) === JSON.stringify(listed.analytics ?? null) &&
			JSON.stringify(fresh.enterprise ?? null) === JSON.stringify(listed.enterprise ?? null) &&
			(fresh.customCode ?? 'none') === (listed.customCode ?? 'none');
		if (!same) void mySites.refresh();
	});

	type Module = { title: string; icon: IconName; description: string; href: string };
	// The parts of the site this person can open, as in the sidebar.
	const modules = $derived.by((): Module[] => {
		const can = site.current?.can;
		const shop = site.current?.shop;
		const analytics = site.current?.analytics;
		const enterprise = site.current?.enterprise;
		if (!can) return [];
		const all: (Module & { show: boolean })[] = [
			{
				title: 'CMS',
				icon: 'DatabaseIcon',
				description: 'Edit collection items, import and export CSV files, and restore history.',
				href: 'cms',
				show: can.modules.cms
			},
			{
				title: 'Publish',
				icon: 'SendIcon',
				description: 'Publish the site to its domains when changes are ready.',
				href: 'publish',
				show: can.publishSite
			},
			{
				title: 'Pages & SEO',
				icon: 'FileTextIcon',
				description: 'Titles, descriptions, Open Graph and page text.',
				href: 'pages',
				show: can.modules.pages
			},
			{
				title: 'Assets',
				icon: 'ImageIcon',
				description: 'Upload and organise images and files.',
				href: 'assets',
				show: can.modules.assets
			},
			{
				title: 'Forms',
				icon: 'InboxIcon',
				description: 'Browse and export form submissions.',
				href: 'forms',
				show: can.modules.forms
			},
			{
				title: 'Products',
				icon: 'PackageIcon',
				description: 'Product details, prices and stock for the site’s shop.',
				href: 'products',
				show: !!shop && shop.products !== 'none'
			},
			{
				title: 'Orders',
				icon: 'ReceiptTextIcon',
				description: 'Track, fulfil and refund the shop’s orders.',
				href: 'orders',
				show: !!shop && shop.orders !== 'none'
			},
			{
				title: 'Analytics',
				icon: 'ChartLineIcon',
				description: 'Visitors, top pages, traffic sources, events and goals.',
				href: 'analytics',
				show: !!analytics?.analyze
			},
			{
				title: 'AI search',
				icon: 'SparklesIcon',
				description: 'How often AI answers mention and cite the site, and which bots visit.',
				href: 'ai-search',
				show: !!analytics?.aeo
			},
			{
				title: 'Optimize',
				icon: 'FlaskConicalIcon',
				description: 'Results of the site’s A/B tests and personalizations.',
				href: 'optimize',
				show: !!analytics?.optimize
			},
			{
				title: 'SEO settings',
				icon: 'FileSearchIcon',
				description: 'Redirects, robots.txt, llms.txt, the sitemap and well-known files.',
				href: 'seo',
				show: !!enterprise && (enterprise.redirects !== 'none' || enterprise.indexing !== 'none')
			},
			{
				title: 'Branches',
				icon: 'GitBranchIcon',
				description: 'Page branches being designed in Webflow: previews, updates and merging.',
				href: 'branches',
				show: !!enterprise && (enterprise.branches ?? 'none') !== 'none'
			},
			{
				title: 'Custom code',
				icon: 'CodeIcon',
				description: 'Scripts on every page or single pages, added through the Webflow app.',
				href: 'custom-code',
				show: (site.current?.customCode ?? 'none') !== 'none'
			},
			{
				title: 'Review',
				icon: 'MessageSquareIcon',
				description: 'Pin comments on the live site, designs and files, and share review links.',
				href: 'review',
				show: can.modules.review
			},
			{
				title: 'Approvals',
				icon: 'CheckIcon',
				description: 'Check held edits side by side before they go live.',
				href: 'approvals',
				show: can.modules.cms
			},
			{
				title: 'People',
				icon: 'UsersIcon',
				description: 'Who can work on this site, and what each person can do.',
				href: 'people',
				show: can.people
			},
			{
				title: 'Webflow team',
				icon: 'ActivityIcon',
				description:
					'What changed in Webflow and who made it, and who has access to the site there.',
				href: 'team',
				show:
					!!enterprise &&
					(!!enterprise.activity ||
						(enterprise.members ?? 'none') !== 'none' ||
						!!enterprise.auditLog)
			},
			{
				title: 'Integrations',
				icon: 'WebhookIcon',
				description: 'Send review activity to Slack, Discord or your own systems.',
				href: 'integrations',
				show: can.people && can.modules.review
			},
			{
				title: 'Settings',
				icon: 'SettingsIcon',
				description: 'Custom fonts, Google tags, Webflow webhooks and the site’s domains.',
				href: 'settings',
				show: can.settings
			}
		];
		return all.filter((m) => m.show);
	});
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
			<Badge variant="outline">Your role: {site.current.roleLabel}</Badge>
		</div>
	{/if}
	<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
		{#each modules as m (m.title)}
			<a href="/s/{page.params.siteId}/{m.href}" class="group rounded-xl">
				<Card.Root class="h-full transition-colors group-hover:bg-muted/50">
					<Card.Header>
						<Card.Title class="flex items-center gap-2">
							<Icon name={m.icon} class="size-4" />{m.title}
						</Card.Title>
						<Card.Description>{m.description}</Card.Description>
						<Card.Action>
							<Icon name="ChevronRightIcon" class="size-4 text-muted-foreground" />
						</Card.Action>
					</Card.Header>
				</Card.Root>
			</a>
		{:else}
			{#if !site.ready && !site.error}
				{#each [1, 2, 3] as i (i)}<Skeleton class="h-24 rounded-xl" />{/each}
			{/if}
		{/each}
	</div>
</div>
