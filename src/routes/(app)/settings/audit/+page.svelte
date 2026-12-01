<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { AUDIT_LABELS } from '#lib/audit-labels.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import { listAudit } from '#lib/remote/people.remote.js';

	const sites = getMySites();
	let siteId = $state('');
	/** Older pages, appended as the user loads more. */
	let pages = $state<number[]>([]);

	const first = $derived(listAudit({ siteId: siteId || undefined }));
	const realtime = getRealtime();
	live(
		() => realtime.deployment,
		() => [topics.audit],
		() => first.refresh()
	);

	$effect(() => {
		void siteId;
		pages = [];
	});

	const time = (iso: string) =>
		new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
	const describe = (data: Record<string, unknown> | null) => {
		if (!data) return '';
		const parts: string[] = [];
		for (const key of ['name', 'email', 'productName', 'role', 'from', 'to']) {
			if (typeof data[key] === 'string')
				parts.push(
					key === 'from'
						? `from ${data[key]}`
						: key === 'to'
							? `to ${data[key]}`
							: String(data[key])
				);
		}
		return parts.join(' · ');
	};
</script>

{#snippet rows(
	entries: {
		id: string;
		at: string;
		action: string;
		data: Record<string, unknown> | null;
		siteName: string | null;
		actorName: string | null;
		actorEmail: string | null;
	}[]
)}
	{#each entries as e (e.id)}
		<Table.Row>
			<Table.Cell class="text-xs whitespace-nowrap text-muted-foreground">{time(e.at)}</Table.Cell>
			<Table.Cell class="text-sm">{e.actorName ?? e.actorEmail ?? 'System'}</Table.Cell>
			<Table.Cell class="text-sm">{AUDIT_LABELS[e.action] ?? e.action}</Table.Cell>
			<Table.Cell class="text-xs text-muted-foreground">
				{[e.siteName, describe(e.data)].filter(Boolean).join(' · ')}
			</Table.Cell>
		</Table.Row>
	{/each}
{/snippet}

<PageHeader title="Audit log" />
<div class="flex max-w-5xl flex-col gap-4 p-4 md:p-6">
	<div class="flex items-center gap-2">
		<NativeSelect.Root size="sm" bind:value={siteId} aria-label="Filter by site">
			<NativeSelect.Option value="">All activity</NativeSelect.Option>
			{#each sites.current ?? [] as s (s.id)}<NativeSelect.Option value={s.id}>
					{s.name}
				</NativeSelect.Option>{/each}
		</NativeSelect.Root>
	</div>
	<Card.Root>
		<Card.Content>
			{#if first.error}
				<p class="text-sm text-destructive">{errorMessage(first.error)}</p>
			{:else if !first.ready}
				<div class="flex flex-col gap-3">
					{#each [1, 2, 3, 4, 5, 6] as i (i)}<Skeleton class="h-5 w-full" />{/each}
				</div>
			{:else if first.current.entries.length === 0}
				<p class="text-sm text-muted-foreground">Nothing recorded yet.</p>
			{:else}
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>When</Table.Head><Table.Head>Who</Table.Head><Table.Head>
								What
							</Table.Head><Table.Head>Details</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{@render rows(first.current.entries)}
						{#each pages as before (before)}
							{@const page = listAudit({ siteId: siteId || undefined, before })}
							{#if page.ready}{@render rows(page.current.entries)}{/if}
						{/each}
					</Table.Body>
				</Table.Root>
				{@const last = pages.length
					? listAudit({ siteId: siteId || undefined, before: pages.at(-1) })
					: first}
				{#if last.current?.nextBefore}
					<div class="flex justify-center pt-3">
						<Button
							variant="outline"
							size="sm"
							onclick={() => {
								const next = last.current?.nextBefore;
								if (next) pages = [...pages, next];
							}}
						>
							Load older
						</Button>
					</div>
				{/if}
			{/if}
		</Card.Content>
	</Card.Root>
</div>
