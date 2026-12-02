<script lang="ts">
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Redirects from '#lib/components/seo/redirects.svelte';
	import TextFile from '#lib/components/seo/text-file.svelte';
	import Sitemap from '#lib/components/seo/sitemap.svelte';
	import WellKnown from '#lib/components/seo/well-known.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		llmsTxt,
		redirects,
		robotsTxt,
		seoOverview,
		wellKnownFiles
	} from '#lib/remote/seo-settings.remote.js';

	const siteId = $derived(page.params.siteId!);
	const overviewQ = $derived(seoOverview(siteId));
	const o = $derived(overviewQ.current);

	// Someone else's change (here, in another tab) refreshes the tab that's showing; the others
	// load afresh when opened. Sitemap lists refresh when changed from here; their queries are per
	// collection and language.
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.seo(siteId)],
		() => {
			if (!o) return;
			if (tab === 'redirects') void redirects(siteId).refresh();
			else if (tab === 'robots') void robotsTxt(siteId).refresh();
			else if (tab === 'llms') void llmsTxt(siteId).refresh();
			else if (tab === 'well-known') void wellKnownFiles(siteId).refresh();
		}
	);

	type Tab = 'redirects' | 'robots' | 'llms' | 'sitemap' | 'well-known';
	const tabs = $derived.by(() => {
		if (!o?.enterprise) return [] as { id: Tab; label: string }[];
		const out: { id: Tab; label: string }[] = [];
		if (o.rights.redirects !== 'none') out.push({ id: 'redirects', label: 'Redirects' });
		if (o.rights.indexing !== 'none') {
			out.push({ id: 'robots', label: 'robots.txt' });
			if (o.llms) out.push({ id: 'llms', label: 'llms.txt' });
			if (o.sitemap) out.push({ id: 'sitemap', label: 'Sitemap' });
			out.push({ id: 'well-known', label: 'Well-known files' });
		}
		return out;
	});
	let chosen = $state<string | null>(page.url.searchParams.get('tab'));
	const tab = $derived(tabs.find((t) => t.id === chosen)?.id ?? tabs[0]?.id ?? 'redirects');
	function showTab(next: string) {
		chosen = next;
		const url = new URL(page.url.href);
		if (next === tabs[0]?.id) url.searchParams.delete('tab');
		else url.searchParams.set('tab', next);
		void replaceState(url, page.state);
	}
	const publishHref = $derived(o?.canPublish ? `/s/${siteId}/publish` : null);
</script>

<PageHeader
	title="SEO settings"
	description="Redirects, robots.txt, llms.txt, the sitemap and well-known files of this Webflow Enterprise site."
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if overviewQ.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="FileSearchIcon" /></Empty.Media>
				<Empty.Title>SEO settings unavailable</Empty.Title>
				<Empty.Description>{errorMessage(overviewQ.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" size="sm" onclick={() => void overviewQ.refresh()}>
					Try again
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !o}
		<Skeleton class="h-9 w-80" />
		<Skeleton class="h-96 w-full rounded-xl" />
	{:else if !o.enterprise}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="FileSearchIcon" /></Empty.Media>
				<Empty.Title>Not an Enterprise site</Empty.Title>
				<Empty.Description>
					Webflow lets sites on an Enterprise plan manage redirects, robots.txt and the rest through
					its API. For this site, change them in Webflow's site settings.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<Tabs.Root value={tab} onValueChange={showTab}>
			<div class="overflow-x-auto">
				<Tabs.List>
					{#each tabs as t (t.id)}
						<Tabs.Trigger value={t.id}>{t.label}</Tabs.Trigger>
					{/each}
				</Tabs.List>
			</div>
			<Tabs.Content value="redirects" class="pt-2">
				{#if tab === 'redirects'}
					<Redirects
						{siteId}
						canEdit={o.rights.redirects === 'edit'}
						address={o.address}
						{publishHref}
					/>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="robots" class="pt-2">
				{#if tab === 'robots'}
					<TextFile
						{siteId}
						kind="robots"
						canEdit={o.rights.indexing === 'edit'}
						address={o.address}
						{publishHref}
					/>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="llms" class="pt-2">
				{#if tab === 'llms'}
					<TextFile
						{siteId}
						kind="llms"
						canEdit={o.rights.indexing === 'edit'}
						address={o.address}
						{publishHref}
					/>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="sitemap" class="pt-2">
				{#if tab === 'sitemap'}
					<Sitemap
						{siteId}
						canEdit={o.rights.indexing === 'edit'}
						address={o.address}
						locales={o.locales}
						collections={o.collections}
						{publishHref}
					/>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="well-known" class="pt-2">
				{#if tab === 'well-known'}
					<WellKnown {siteId} canEdit={o.rights.indexing === 'edit'} address={o.address} />
				{/if}
			</Tabs.Content>
		</Tabs.Root>
	{/if}
</div>
