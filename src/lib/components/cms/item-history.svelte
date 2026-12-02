<!-- An item's history: edits in Hitchflow, changes noticed in Webflow, status changes. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import FieldValue from './field-value.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getItemHistory, restoreRevision } from '#lib/remote/cms.remote.js';
	import type { CmsField } from '#lib/cms/types.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';

	let {
		siteId,
		collectionId,
		itemId,
		fields,
		refs,
		canRestore,
		locale,
		onRestored
	}: {
		siteId: string;
		collectionId: string;
		itemId: string;
		fields: CmsField[];
		refs: Record<string, { name: string; collectionId: string }>;
		canRestore: boolean;
		/** A secondary language's tag: that translation's history. */
		locale?: string;
		onRestored?: () => void;
	} = $props();

	const history = $derived(getItemHistory({ siteId, collectionId, itemId, locale }));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.collection(siteId, collectionId)],
		() => history.refresh()
	);
	let open = $state<string | null>(null);
	let busy = $state(false);
	const entry = $derived(history.current?.find((r) => r.id === open));
	const fieldOf = (slug: string) => fields.find((f) => f.slug === slug);
	const names = (data: Record<string, unknown>) =>
		Object.keys(data)
			.map((s) => fieldOf(s)?.displayName ?? s)
			.join(', ');

	const VERBS: Record<string, string> = {
		edit: 'edited',
		create: 'created this item',
		restore: 'restored',
		webflow: 'Changed in Webflow:',
		publish: 'published',
		unpublish: 'unpublished',
		archive: 'archived',
		unarchive: 'restored from the archive',
		draft: 'set this to draft',
		ready: 'queued this for publishing',
		delete: 'deleted'
	};
	const describe = (r: { kind: string; actor: string | null; after: Record<string, unknown> }) => {
		const fieldsChanged = Object.keys(r.after).length ? names(r.after) : '';
		if (r.kind === 'webflow') return `Changed in Webflow: ${fieldsChanged}`;
		const who = r.actor ?? 'Someone';
		return ['edit', 'restore'].includes(r.kind)
			? `${who} ${VERBS[r.kind]} ${fieldsChanged}`
			: `${who} ${VERBS[r.kind] ?? r.kind}`;
	};

	async function restore(side: 'before' | 'after') {
		if (!entry) return;
		busy = true;
		try {
			const result = await restoreRevision({
				siteId,
				collectionId,
				itemId,
				revisionId: entry.id,
				side
			});
			if (result.ok) {
				toast.success('Restored.');
				open = null;
				void history.refresh();
				onRestored?.();
			} else
				toast.error(
					result.reason === 'deleted'
						? 'This item was deleted.'
						: 'Someone changed it meanwhile; try again.'
				);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>History</Card.Title>
	</Card.Header>
	<Card.Content>
		{#if !history.current}
			<div class="grid gap-2"><Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-2/3" /></div>
		{:else if history.current.length === 0}
			<p class="text-sm text-muted-foreground">
				No changes recorded yet. Edits made here, and changes noticed from Webflow, appear here.
			</p>
		{:else}
			<ol class="grid gap-2.5">
				{#each history.current.slice(0, 20) as r (r.id)}
					<li>
						<button
							type="button"
							class="grid w-full gap-0.5 rounded-md text-start text-sm hover:bg-muted disabled:hover:bg-transparent"
							disabled={!Object.keys(r.after).length && !Object.keys(r.before).length}
							onclick={() => (open = r.id)}
						>
							<span class="line-clamp-2">{describe(r)}</span>
							<span class="text-xs text-muted-foreground" title={formatDateTime(r.createdAt)}>
								{timeAgo(r.createdAt, clock.now)}
							</span>
						</button>
					</li>
				{/each}
			</ol>
		{/if}
	</Card.Content>
</Card.Root>

<Dialog.Root open={!!entry} onOpenChange={(o) => !o && (open = null)}>
	<Dialog.Content class="sm:max-w-3xl">
		{#if entry}
			<Dialog.Header>
				<Dialog.Title>{describe(entry)}</Dialog.Title>
				<Dialog.Description>{formatDateTime(entry.createdAt)}</Dialog.Description>
			</Dialog.Header>
			<div class="grid max-h-[60vh] gap-4 overflow-y-auto">
				{#each Object.keys({ ...entry.before, ...entry.after }) as slug (slug)}
					{@const field = fieldOf(slug)}
					{#if field}
						<section class="grid gap-2">
							<h3 class="text-sm font-medium">{field.displayName}</h3>
							<div class="grid gap-2 sm:grid-cols-2">
								<div
									class="grid gap-1 rounded-md border border-destructive/30 bg-destructive/5 p-2"
								>
									<span class="text-xs text-muted-foreground">Before</span>
									<FieldValue {field} value={entry.before[slug]} {refs} {siteId} />
								</div>
								<div
									class="grid gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2"
								>
									<span class="text-xs text-muted-foreground">After</span>
									<FieldValue {field} value={entry.after[slug]} {refs} {siteId} />
								</div>
							</div>
						</section>
					{/if}
				{/each}
			</div>
			{#if canRestore && Object.keys(entry.before).length}
				<Dialog.Footer>
					<Button variant="outline" disabled={busy} onclick={() => restore('after')}>
						Restore “after”
					</Button>
					<Button disabled={busy} onclick={() => restore('before')}>Undo this change</Button>
				</Dialog.Footer>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
