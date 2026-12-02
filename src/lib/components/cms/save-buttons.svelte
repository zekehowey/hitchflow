<!--
  Webflow's three ways to save: "Save as draft" holds changes back, "Save" queues them for the
  next site publish, "Publish" puts the item live now.
-->
<script lang="ts">
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as ButtonGroup from '#lib/components/ui/button-group/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import type { SaveMode } from '#lib/cms/editor.svelte.js';

	let {
		onSave,
		busy = null,
		canSave,
		canPublish,
		canQueue = true,
		approval = false,
		publishLabel = 'Publish'
	}: {
		onSave: (mode: SaveMode) => void;
		busy?: SaveMode | null;
		/** Something to save (an edit, or a new item). */
		canSave: boolean;
		/** The person's role may publish. */
		canPublish: boolean;
		/** May queue changes for the next site publish; drafts-only roles may not. */
		canQueue?: boolean;
		/** Changes need approval: one button that sends them for review. */
		approval?: boolean;
		publishLabel?: string;
	} = $props();
</script>

{#if approval}
	<Button
		size="sm"
		disabled={!canSave || !!busy}
		onclick={() => onSave('save')}
		title="Your changes go live once someone approves them. (Ctrl+S)"
	>
		{#if busy === 'save'}<Spinner />{:else}<Icon name="SendIcon" />{/if}Submit for approval
	</Button>
{:else if !canQueue}
	<Button
		size="sm"
		disabled={!canSave || !!busy}
		onclick={() => onSave('draft')}
		title="Your role saves drafts; someone else publishes them. (Ctrl+S)"
	>
		{#if busy === 'draft'}<Spinner />{:else}<Icon name="SaveIcon" />{/if}Save draft
	</Button>
{:else}
	<ButtonGroup.Root>
		<Button
			size="sm"
			variant={canPublish ? 'outline' : 'default'}
			disabled={!canSave || !!busy}
			onclick={() => onSave('save')}
			title="Save. Changes go live with the next site publish. (Ctrl+S)"
		>
			{#if busy === 'save'}<Spinner />{:else}<Icon name="SaveIcon" />{/if}Save
		</Button>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						size="icon-sm"
						variant={canPublish ? 'outline' : 'default'}
						aria-label="More ways to save"
						disabled={!canSave || !!busy}
					>
						<Icon name="ChevronDownIcon" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="w-64">
				<DropdownMenu.Item onSelect={() => onSave('draft')}>
					<Icon name="PencilIcon" />
					<div class="grid">
						<span>Save as draft</span>
						<span class="text-xs text-muted-foreground">Held back until you publish it</span>
					</div>
				</DropdownMenu.Item>
				<DropdownMenu.Item onSelect={() => onSave('save')}>
					<Icon name="SaveIcon" />
					<div class="grid">
						<span>Save</span>
						<span class="text-xs text-muted-foreground">Goes live with the next site publish</span>
					</div>
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</ButtonGroup.Root>
{/if}
{#if canPublish && !approval}
	<Button
		size="sm"
		disabled={!!busy}
		onclick={() => onSave('publish')}
		title="Save and put this item live now"
	>
		{#if busy === 'publish'}<Spinner />{:else}<Icon name="SendIcon" />{/if}{publishLabel}
	</Button>
{/if}
