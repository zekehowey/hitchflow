<script lang="ts">
	import { onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { goto, invalidateAll } from '$app/navigation';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import AppSidebar from '#lib/components/app/app-sidebar.svelte';
	import { AppRealtime } from '#lib/realtime/realtime.svelte.js';
	import { live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	async function recheckAccess() {
		await invalidateAll();
		const sites = getMySites();
		await sites.refresh();
		const siteId = page.params.siteId;
		if (siteId && !sites.current?.some((s) => s.id === siteId)) await goto('/', { replace: true });
	}

	async function exitViewAs() {
		await fetch('/api/view-as', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ userId: null })
		});
		// A full reload: every query and socket should belong to the real account again.
		location.assign('/settings/users');
	}

	const realtime = new AppRealtime(() => void recheckAccess());
	onDestroy(() => realtime.close());

	$effect(() => realtime.useSite(page.params.siteId ?? null));
	$effect(() => realtime.setPresence(page.url.pathname));

	// Another admin changed the branding or the list of sites: show it without a reload.
	live(
		() => realtime.deployment,
		() => [topics.branding],
		() => invalidateAll()
	);
	live(
		() => realtime.deployment,
		() => [topics.sites],
		() => getMySites().refresh()
	);
</script>

{#if data.viewAs}
	<div
		class="sticky top-0 z-50 flex items-center justify-center gap-3 bg-amber-500 px-4 py-1.5 text-sm font-medium text-amber-950"
		role="status"
	>
		<span>Viewing as {data.user.name}. This is a read-only preview.</span>
		<button
			type="button"
			class="rounded-md bg-amber-950/10 px-2 py-0.5 hover:bg-amber-950/20"
			onclick={exitViewAs}
		>
			Exit
		</button>
	</div>
{/if}
<Sidebar.Provider>
	<AppSidebar user={data.user} />
	<Sidebar.Inset>
		{@render children()}
	</Sidebar.Inset>
</Sidebar.Provider>
