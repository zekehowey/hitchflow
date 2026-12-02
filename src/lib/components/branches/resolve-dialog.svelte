<!--
	Updating a branch with main, or merging it into main. When both changed the same styles or
	components, Webflow needs to know which side to keep for each one. If they change while the
	dialog is open (someone working in Webflow), the new list is shown to choose again.
-->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { branchConflictList, mergeBranch, updateBranch } from '#lib/remote/branches.remote.js';
	import {
		conflictKey,
		resolutionsFor,
		type Branch,
		type BranchConflict,
		type BranchTaskType,
		type Resolution
	} from '#lib/webflow-branches.js';

	let {
		siteId,
		branch,
		action = $bindable(null),
		onstarted
	}: {
		siteId: string;
		branch: Pick<Branch, 'id' | 'pageName'>;
		/** Which to do; null closes the dialog. */
		action: 'update' | 'merge' | null;
		onstarted: (taskId: string, type: BranchTaskType) => void;
	} = $props();

	const q = $derived(action ? branchConflictList({ siteId, branchId: branch.id }) : null);
	/** Conflicts Webflow reported when asked to go ahead, newer than the ones loaded. */
	let reported = $state<BranchConflict[] | null>(null);
	const conflicts = $derived(reported ?? q?.current ?? null);
	let chosen = $state<Record<string, Resolution | undefined>>({});
	let busy = $state(false);
	let changedNote = $state(false);
	/** Conflicts that appeared after the list was first shown. */
	let fresh = $state<string[]>([]);

	// Fresh conflicts each time it opens: they change as people work in Webflow.
	let opened = false;
	$effect(() => {
		if (action && !opened) {
			opened = true;
			reported = null;
			chosen = {};
			changedNote = false;
			fresh = [];
			// A list kept from an earlier opening is read again; a new one is being read already.
			if (q?.current !== undefined) void q.refresh();
		} else if (!action) opened = false;
	});

	const resolutions = $derived(conflicts ? resolutionsFor(conflicts, chosen) : null);
	const merging = $derived(action === 'merge');

	function all(side: Resolution) {
		chosen = Object.fromEntries((conflicts ?? []).map((c) => [conflictKey(c), side]));
	}

	async function go() {
		if (!resolutions || !action) return;
		busy = true;
		try {
			const run = merging ? mergeBranch : updateBranch;
			const res = await run({ siteId, branchId: branch.id, resolutions });
			if (res.conflicts) {
				// Someone changed main or the branch: keep the choices that still apply.
				const keys = res.conflicts.map(conflictKey);
				const shown = (conflicts ?? []).map(conflictKey);
				chosen = Object.fromEntries(Object.entries(chosen).filter(([k]) => keys.includes(k)));
				fresh = keys.filter((k) => !shown.includes(k));
				reported = res.conflicts;
				changedNote = true;
				toast.warning('The conflicts changed since they were shown. Check the choices again.');
				return;
			}
			if (res.taskId) onstarted(res.taskId, merging ? 'branch_merge' : 'branch_update');
			action = null;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root
	open={action !== null}
	onOpenChange={(open) => {
		if (!open && !busy) action = null;
	}}
>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{merging ? `Merge “${branch.pageName}” into main` : `Update “${branch.pageName}” with main`}
			</Dialog.Title>
			<Dialog.Description>
				{#if merging}
					The branch’s changes become part of the main design and the branch is removed. Visitors
					see them the next time the site is published.
				{:else}
					Brings the changes made to main since this branch was made into it, so it can be merged
					cleanly later.
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		{#if q?.error && !reported}
			<p class="text-sm text-destructive" role="alert">{errorMessage(q.error)}</p>
		{:else if !conflicts}
			<div class="grid gap-2" aria-busy="true">
				<Skeleton class="h-12 w-full" />
				<Skeleton class="h-12 w-full" />
			</div>
		{:else if conflicts.length}
			<div class="grid gap-3">
				{#if changedNote}
					<p class="text-sm text-amber-700 dark:text-amber-400" role="status">
						<Icon name="TriangleAlertIcon" class="me-1 inline size-4 align-text-bottom" />The
						conflicts changed while you were choosing. New ones are marked; your other choices are
						kept.
					</p>
				{/if}
				<p class="text-sm">
					{conflicts.length === 1
						? 'Main and this branch both changed one thing. Choose which version to keep.'
						: `Main and this branch both changed ${conflicts.length} things. Choose which version to keep for each.`}
				</p>
				<div class="flex flex-wrap gap-2">
					<Button size="sm" variant="outline" onclick={() => all('main')}>
						Keep main’s for all
					</Button>
					<Button size="sm" variant="outline" onclick={() => all('branch')}>
						Keep the branch’s for all
					</Button>
				</div>
				<ul class="max-h-80 divide-y overflow-y-auto rounded-lg border" aria-label="Conflicts">
					{#each conflicts as c (conflictKey(c))}
						<li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5">
							<div class="min-w-0">
								<p class="flex flex-wrap items-center gap-2 text-sm font-medium">
									<span class="break-words">{c.name}</span>
									<Badge variant="outline">{c.type === 'style' ? 'Style' : 'Component'}</Badge>
									{#if fresh.includes(conflictKey(c))}<Badge>New</Badge>{/if}
								</p>
								{#if c.updatedBy || c.updatedAt}
									<p class="text-xs text-muted-foreground">
										{c.updatedBy ? `Changed by ${c.updatedBy}` : 'Changed'}
										{#if c.updatedAt}
											<time datetime={c.updatedAt} title={formatDateTime(c.updatedAt)}>
												{timeAgo(c.updatedAt, clock.now)}
											</time>
										{/if}
									</p>
								{/if}
							</div>
							<ToggleGroup.Root
								type="single"
								variant="outline"
								size="sm"
								bind:value={
									() => chosen[conflictKey(c)] ?? '',
									(v: string) => {
										chosen = { ...chosen, [conflictKey(c)]: v ? (v as Resolution) : undefined };
									}
								}
								aria-label="Which version of {c.name} to keep"
							>
								<ToggleGroup.Item value="main">Main</ToggleGroup.Item>
								<ToggleGroup.Item value="branch">Branch</ToggleGroup.Item>
							</ToggleGroup.Root>
						</li>
					{/each}
				</ul>
			</div>
		{:else}
			<p class="text-sm text-muted-foreground">
				<Icon name="CircleCheckIcon" class="me-1 inline size-4 align-text-bottom" />No conflicts:
				nothing to choose.
			</p>
		{/if}

		<Dialog.Footer>
			<Button variant="outline" disabled={busy} onclick={() => (action = null)}>Cancel</Button>
			<Button disabled={busy || !resolutions} onclick={go}>
				{#if busy}<Spinner />{:else}<Icon name={merging ? 'GitMergeIcon' : 'RefreshCwIcon'} />{/if}
				{merging ? 'Merge into main' : 'Update with main'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
