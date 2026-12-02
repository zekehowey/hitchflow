<!--
	The Webflow workspace's audit log, for owners and admins: sign-ins, invitations, and changes to
	workspace members, site access, custom roles and settings. Filtered by Webflow.
-->
<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { Held } from '#lib/held.svelte.js';
	import { formatDateTime } from '#lib/time.js';
	import { workspaceAudit } from '#lib/remote/webflow-team.remote.js';
	import { AUDIT_PAGE, AUDIT_TYPES, describeAudit, type AuditType } from '#lib/webflow-team.js';

	let { siteId }: { siteId: string } = $props();

	let type = $state('');
	let days = $state('30');
	const args = $derived({
		siteId,
		eventType: (type || null) as AuditType | null,
		days: Number(days) as 7 | 30 | 90 | 365
	});
	const first = $derived(workspaceAudit({ ...args, offset: 0 }));
	// Keeps the last result on screen, dimmed, while another filter loads.
	const held = new Held(
		() => first,
		() => siteId
	);
	let more = $state<number[]>([]);
	const older = $derived(more.map((offset) => workspaceAudit({ ...args, offset })));
	const events = $derived([
		...(held.data?.events ?? []),
		...older.flatMap((q) => q.current?.events ?? [])
	]);
	const total = $derived(held.data?.total ?? null);
	const nextOffset = $derived(AUDIT_PAGE * (more.length + 1));
	const hasMore = $derived(total !== null && nextOffset < total);
	const loadingMore = $derived(older.some((q) => !q.ready && !q.error));
	const typeLabel = (t: string) => AUDIT_TYPES.find((x) => x.id === t)?.label ?? t;

	function choose() {
		more = [];
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Workspace audit log</Card.Title>
		<Card.Description>
			Sign-ins, invitations and changes to who has access across the site's Webflow workspace. Only
			owners and admins see this.
		</Card.Description>
		<Card.Action>
			<Button
				size="sm"
				variant="outline"
				onclick={() => {
					more = [];
					void first.refresh();
				}}
			>
				<Icon name="RefreshCwIcon" />Refresh
			</Button>
		</Card.Action>
	</Card.Header>
	<Card.Content class="grid gap-4">
		<div class="grid gap-3 sm:grid-cols-2 md:max-w-xl">
			<Field.Field>
				<Field.Label for="audit-type">What</Field.Label>
				<NativeSelect.Root id="audit-type" bind:value={type} onchange={choose}>
					<NativeSelect.Option value="">Everything</NativeSelect.Option>
					{#each AUDIT_TYPES as t (t.id)}
						<NativeSelect.Option value={t.id}>{t.label}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</Field.Field>
			<Field.Field>
				<Field.Label for="audit-days">When</Field.Label>
				<NativeSelect.Root id="audit-days" bind:value={days} onchange={choose}>
					<NativeSelect.Option value="7">Last 7 days</NativeSelect.Option>
					<NativeSelect.Option value="30">Last 30 days</NativeSelect.Option>
					<NativeSelect.Option value="90">Last 90 days</NativeSelect.Option>
					<NativeSelect.Option value="365">Last year</NativeSelect.Option>
				</NativeSelect.Root>
			</Field.Field>
		</div>
		{#if held.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(held.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void first.refresh()}>Try again</Button>
			</div>
		{:else if !held.data}
			<div class="grid gap-3">
				{#each [1, 2, 3, 4, 5] as i (i)}<Skeleton class="h-8 w-full" />{/each}
			</div>
		{:else if events.length}
			<p class="text-sm text-muted-foreground" role="status">
				{events.length} of {total ?? events.length} events
			</p>
			<div
				class="overflow-x-auto rounded-lg border transition-opacity"
				class:opacity-60={held.stale}
			>
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head class="w-44">When</Table.Head>
							<Table.Head>Who</Table.Head>
							<Table.Head>What</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each events as e, i (`${e.timestamp}:${i}`)}
							<Table.Row>
								<Table.Cell class="align-top text-xs whitespace-nowrap text-muted-foreground">
									{e.timestamp ? formatDateTime(e.timestamp) : '—'}
								</Table.Cell>
								<Table.Cell class="max-w-56 truncate align-top text-sm" title={e.actor?.email}>
									{e.actor?.email ?? 'Webflow'}
								</Table.Cell>
								<Table.Cell class="align-top text-sm">
									<span class="break-words">{describeAudit(e)}</span>
									<Badge variant="outline" class="ms-1">{typeLabel(e.eventType)}</Badge>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</div>
			{#if hasMore}
				<Button
					size="sm"
					variant="outline"
					class="justify-self-start"
					disabled={loadingMore}
					onclick={() => (more = [...more, nextOffset])}
				>
					{#if loadingMore}<Spinner />{/if}
					Load older
				</Button>
			{/if}
		{:else}
			<p class="text-sm text-muted-foreground">Nothing recorded in this period.</p>
		{/if}
	</Card.Content>
</Card.Root>
