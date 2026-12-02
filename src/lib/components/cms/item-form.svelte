<!-- The fields of one item, editable, with who-is-where presence, soft locks and conflicts. -->
<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import Icon from '#lib/components/icon.svelte';
	import FieldInput from './inputs/field-input.svelte';
	import FieldValue from './field-value.svelte';
	import { fieldType } from '#lib/cms/fields.js';
	import { sameValue } from '#lib/cms/values.js';
	import { needsTranslation } from '#lib/locales.js';
	import type { ItemEditor } from '#lib/cms/editor.svelte.js';
	import type { PresenceEntry } from '#lib/realtime/protocol.js';
	import { cn } from '#lib/utils.js';
	import type { FieldMode, RichTextRules } from '#lib/permissions/policy.js';

	let {
		editor,
		siteId,
		names,
		canEdit,
		others = {},
		modes = {},
		richText,
		source,
		onFocusField
	}: {
		editor: ItemEditor;
		siteId: string;
		names: Record<string, { name: string; collectionId: string }>;
		canEdit: boolean;
		/** Other people focused on each field, by slug. */
		others?: Record<string, PresenceEntry[]>;
		/** The person's rights per field: read-only fields are shown, not edited. */
		modes?: Record<string, FieldMode>;
		/** Formatting the person's role may add to rich text. */
		richText?: RichTextRules;
		/** Translating: the original language's values, shown above each field to work from. */
		source?: { label: string; data: Record<string, unknown> };
		onFocusField?: (slug: string | null) => void;
	} = $props();

	const hasValue = (v: unknown) =>
		!(v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length));

	/** Fields this person chose to edit even though someone else is in them. */
	const unlocked = new SvelteSet<string>();
	const itemName = $derived(typeof editor.draft.name === 'string' ? editor.draft.name : '');
	const firstName = (name: string) => name.split(/\s+/)[0];
</script>

<div class="flex flex-col gap-3">
	{#each editor.fields as field, i (field.id)}
		{@const here = others[field.slug] ?? []}
		{@const locked = here.length > 0 && !unlocked.has(field.slug)}
		{@const error = editor.showErrors ? editor.errors[field.slug] : undefined}
		{@const conflict = field.slug in editor.conflicts}
		{@const id = `field-${field.slug}`}
		{#if i > 0}<Separator />{/if}
		<section
			class={cn(
				'relative -mx-3 grid gap-1.5 rounded-lg px-3 py-2 transition-shadow',
				here.length && 'ring-2'
			)}
			style={here.length ? `--tw-ring-color:${here[0].color}` : undefined}
			aria-labelledby="{id}-label"
		>
			<div class="flex flex-wrap items-center gap-1.5">
				<label id="{id}-label" for={id} class="flex items-center gap-1.5 text-sm font-medium">
					<Icon name={fieldType(field).icon} class="size-3.5 text-muted-foreground" />
					{field.displayName}
					{#if field.isRequired}<span class="text-destructive" aria-label="required">*</span>{/if}
				</label>
				{#if editor.isDirty(field.slug) && !conflict}
					<span class="text-xs text-amber-600 dark:text-amber-400">Edited</span>
				{/if}
				{#each here as person (person.userId)}
					<span
						class="rounded-full px-1.5 py-0.5 text-[0.6875rem] font-medium text-white"
						style="background:{person.color}"
					>
						{firstName(person.name)} is editing
					</span>
				{/each}
				<span class="ms-auto text-xs text-muted-foreground">{fieldType(field).label}</span>
			</div>
			{#if field.helpText}
				<p class="text-xs text-muted-foreground">{field.helpText}</p>
			{/if}
			{#if source}
				{@const original = source.data[field.slug]}
				<div class="grid gap-1 rounded-md border border-dashed bg-muted/40 px-2.5 py-2">
					<div class="flex items-center gap-2">
						<span class="text-xs font-medium text-muted-foreground">{source.label}</span>
						{#if needsTranslation(field) && hasValue(original) && sameValue(original, editor.draft[field.slug])}
							<span class="text-xs text-amber-700 dark:text-amber-400">Not translated yet</span>
						{/if}
						{#if canEdit && hasValue(original) && !sameValue(original, editor.draft[field.slug])}
							<Button
								type="button"
								size="xs"
								variant="ghost"
								class="ms-auto"
								aria-label="Copy the {source.label} {field.displayName}"
								onclick={() => editor.set(field.slug, structuredClone(original))}
							>
								<Icon name="CopyIcon" />Copy
							</Button>
						{/if}
					</div>
					<div class="max-h-48 overflow-auto text-sm">
						{#if hasValue(original)}
							<FieldValue {field} value={original} refs={names} {siteId} />
						{:else}
							<span class="text-muted-foreground">Empty</span>
						{/if}
					</div>
				</div>
			{/if}

			{#if canEdit && field.isEditable && (modes[field.slug] ?? 'edit') === 'edit'}
				<div class="relative">
					<FieldInput
						{field}
						value={editor.draft[field.slug]}
						onChange={(v) => editor.set(field.slug, v)}
						{siteId}
						{id}
						{names}
						{itemName}
						{richText}
						disabled={locked}
						invalid={!!error}
						onfocus={() => onFocusField?.(field.slug)}
						onblur={() => onFocusField?.(null)}
					/>
					{#if locked}
						<div
							class="absolute inset-0 flex items-center justify-center gap-2 rounded-md bg-background/70 backdrop-blur-[1px]"
						>
							<span class="text-sm">
								{here.map((p) => firstName(p.name)).join(', ')} is editing this
							</span>
							<Button
								type="button"
								size="sm"
								variant="outline"
								onclick={() => unlocked.add(field.slug)}
							>
								Edit anyway
							</Button>
						</div>
					{/if}
				</div>
			{:else}
				<FieldValue {field} value={editor.draft[field.slug]} refs={names} {siteId} />
			{/if}

			{#if error}
				<p class="text-xs text-destructive" role="alert">{error}</p>
			{/if}

			{#if conflict}
				<div
					class="mt-1 grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3"
					role="alert"
				>
					<p class="flex items-center gap-1.5 text-sm font-medium">
						<Icon name="TriangleAlertIcon" class="size-4 text-amber-600" />
						Someone else changed this field while you were editing it.
					</p>
					<div class="grid gap-1">
						<span class="text-xs text-muted-foreground">Their version</span>
						<div class="max-h-48 overflow-auto rounded border bg-background p-2">
							<FieldValue {field} value={editor.conflicts[field.slug]} refs={names} {siteId} />
						</div>
					</div>
					<div class="flex flex-wrap gap-2">
						<Button
							type="button"
							size="sm"
							variant="outline"
							onclick={() => editor.resolve(field.slug, 'theirs')}
						>
							Use theirs
						</Button>
						<Button
							type="button"
							size="sm"
							variant="outline"
							onclick={() => editor.resolve(field.slug, 'mine')}
						>
							Keep mine
						</Button>
					</div>
				</div>
			{/if}
		</section>
	{/each}
</div>
