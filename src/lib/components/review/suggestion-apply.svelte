<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { saveItem } from '#lib/remote/cms.remote.js';
	import { recordSuggestion, suggestionTarget } from '#lib/remote/review.remote.js';
	import type { CanvasThread } from '#lib/review/types.js';

	let { siteId, projectId, thread }: { siteId: string; projectId: string; thread: CanvasThread } =
		$props();

	const target = $derived(suggestionTarget({ siteId, projectId, threadId: thread.id }));
	let busy = $state(false);

	async function apply() {
		const t = target.current;
		if (t?.kind !== 'cms' || busy) return;
		busy = true;
		try {
			const result = await saveItem({
				siteId,
				collectionId: t.item.collectionId,
				itemId: t.item.itemId,
				fieldData: { [t.field.slug]: t.proposed },
				base: { [t.field.slug]: t.base }
			});
			if (!result.ok) {
				toast.error(
					result.reason === 'deleted'
						? 'That item was deleted in Webflow.'
						: 'The item changed in the meantime. Check it in the editor, then try again.'
				);
				await target.refresh();
				return;
			}
			const pending = 'pending' in result && result.pending;
			const outcome = pending ? 'requested' : t.writeMode === 'draft' ? 'draft' : 'applied';
			await recordSuggestion({
				siteId,
				projectId,
				threadId: thread.id,
				outcome,
				requestId: pending ? result.requestId : undefined,
				target: {
					collectionId: t.item.collectionId,
					itemId: t.item.itemId,
					itemName: t.item.itemName,
					field: t.field.displayName
				}
			});
			toast.success(
				outcome === 'applied'
					? 'Applied to the CMS.'
					: outcome === 'draft'
						? 'Saved as a draft in the CMS.'
						: 'Sent for approval.'
			);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	const copy = (text: string) =>
		void navigator.clipboard.writeText(text).then(() => toast.success('Copied'));
</script>

{#if thread.suggestion && !thread.suggestion.outcome}
	<div class="flex flex-col gap-2 rounded-md border p-2 text-xs">
		{#if target.error}
			<p class="text-destructive">{errorMessage(target.error)}</p>
		{:else if !target.current}
			<Skeleton class="h-8 w-full" />
		{:else if target.current.kind === 'cms'}
			{@const t = target.current}
			<p>
				Found in the CMS: <strong>{t.item.collectionName}</strong> › {t.item.itemName} ›
				<strong>{t.field.displayName}</strong>.
			</p>
			<div class="flex flex-wrap gap-2">
				{#if t.editable}
					<Button size="sm" onclick={apply} disabled={busy}>
						<Icon name="CheckIcon" />
						{t.writeMode === 'approval'
							? 'Send for approval'
							: t.writeMode === 'draft'
								? 'Save as draft'
								: 'Apply to CMS'}
					</Button>
				{:else}
					<p class="text-muted-foreground">Your role can't edit {t.field.displayName}.</p>
				{/if}
				<Button size="sm" variant="ghost" href={t.item.href}>Open in editor</Button>
			</div>
		{:else if target.current.kind === 'unmatched'}
			<p>
				{target.current.reason === 'ambiguous'
					? `This text appears more than once in ${target.current.item.itemName}, so it can't be changed automatically.`
					: `This text wasn't found in ${target.current.item.itemName}'s text fields. It may be part of the page design, or span formatting.`}
			</p>
			<Button size="sm" variant="ghost" class="self-start" href={target.current.item.href}>
				Open in editor
			</Button>
		{:else if target.current.kind === 'static'}
			<p>This text is part of the page design, not the CMS. A designer can change it in Webflow.</p>
			<Button
				size="sm"
				variant="ghost"
				class="self-start"
				onclick={() =>
					copy(`Change:\n${thread.suggestion!.before}\n\nTo:\n${thread.suggestion!.after}`)}
			>
				<Icon name="CopyIcon" /> Copy for the designer
			</Button>
		{/if}
	</div>
{/if}
