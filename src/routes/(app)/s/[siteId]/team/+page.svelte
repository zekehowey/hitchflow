<script lang="ts">
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Activity from '#lib/components/team/activity.svelte';
	import Members from '#lib/components/team/members.svelte';
	import AuditLog from '#lib/components/team/audit-log.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { teamOverview, webflowMembers } from '#lib/remote/webflow-team.remote.js';

	const siteId = $derived(page.params.siteId!);
	const overviewQ = $derived(teamOverview(siteId));
	const o = $derived(overviewQ.current);

	type Tab = 'activity' | 'members' | 'audit';
	const tabs = $derived.by(() => {
		if (!o?.enterprise) return [] as { id: Tab; label: string }[];
		const out: { id: Tab; label: string }[] = [];
		if (o.activity) out.push({ id: 'activity', label: 'Activity' });
		if (o.members) out.push({ id: 'members', label: 'Members' });
		// Only a workspace token can read it; most sites are connected with a site token.
		if (o.audit?.available) out.push({ id: 'audit', label: 'Workspace audit log' });
		return out;
	});
	let chosen = $state<string | null>(page.url.searchParams.get('tab'));
	const tab = $derived(tabs.find((t) => t.id === chosen)?.id ?? tabs[0]?.id ?? 'activity');
	function showTab(next: string) {
		chosen = next;
		const url = new URL(page.url.href);
		if (next === tabs[0]?.id) url.searchParams.delete('tab');
		else url.searchParams.set('tab', next);
		void replaceState(url, page.state);
	}

	// Someone else giving, changing or removing access here refreshes the members shown.
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.team(siteId)],
		() => {
			if (tab === 'members' && o?.members?.available) void webflowMembers(siteId).refresh();
		}
	);

	const reconnect = $derived(
		o?.admin ? 'Reconnect it from Sites with' : 'Ask an admin to reconnect it with'
	);
</script>

<PageHeader
	title="Webflow team"
	description="What changed in Webflow and who made it, and who can work on this site there."
/>

{#snippet unavailable(title: string, text: string)}
	<Empty.Root class="border">
		<Empty.Header>
			<Empty.Media variant="icon"><Icon name="ActivityIcon" /></Empty.Media>
			<Empty.Title>{title}</Empty.Title>
			<Empty.Description>{text}</Empty.Description>
		</Empty.Header>
		{#if o?.admin}
			<Empty.Content>
				<Button size="sm" variant="outline" href="/sites">Sites</Button>
			</Empty.Content>
		{/if}
	</Empty.Root>
{/snippet}

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if overviewQ.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="ActivityIcon" /></Empty.Media>
				<Empty.Title>Webflow team unavailable</Empty.Title>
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
				<Empty.Media variant="icon"><Icon name="ActivityIcon" /></Empty.Media>
				<Empty.Title>Not an Enterprise site</Empty.Title>
				<Empty.Description>
					Webflow shares a site's activity log and members through its API for sites on an
					Enterprise plan. For this site, see them in Webflow.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !tabs.length}
		{@render unavailable(
			'Nothing to show',
			"Your role on this site doesn't include its Webflow activity or members."
		)}
	{:else}
		<Tabs.Root value={tab} onValueChange={showTab}>
			<div class="overflow-x-auto">
				<Tabs.List>
					{#each tabs as t (t.id)}
						<Tabs.Trigger value={t.id}>{t.label}</Tabs.Trigger>
					{/each}
				</Tabs.List>
			</div>
			<Tabs.Content value="activity" class="pt-2">
				{#if tab === 'activity' && o.activity}
					{#if o.activity.available}
						<Activity {siteId} />
					{:else}
						{@render unavailable(
							'Activity log unavailable',
							o.activity.missingScope
								? `This site's Webflow token can't read its activity log. ${reconnect} the site_activity:read scope.`
								: "Webflow didn't share this site's activity log. Try again later."
						)}
					{/if}
				{/if}
			</Tabs.Content>
			<Tabs.Content value="members" class="pt-2">
				{#if tab === 'members' && o.members}
					{#if o.members.available}
						<Members
							{siteId}
							canEdit={o.members.access === 'edit'}
							pickFromWorkspace={o.members.workspace}
						/>
					{:else}
						{@render unavailable(
							'Members unavailable',
							o.members.missingScope
								? `This site's Webflow token can't read who has access. ${reconnect} the site_access:read and site_access:write scopes.`
								: "Webflow didn't share who has access to this site. Try again later."
						)}
					{/if}
				{/if}
			</Tabs.Content>
			<Tabs.Content value="audit" class="pt-2">
				{#if tab === 'audit' && o.audit?.available}
					<AuditLog {siteId} />
				{/if}
			</Tabs.Content>
		</Tabs.Root>
	{/if}
</div>
