<!--
  One string to translate: the original above, then the translation. Text that is one element
  with only words inside (most headings and paragraphs) is edited as plain text, keeping the
  element's tag and attributes; text with formatting or links is edited as HTML.
-->
<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { htmlText, plainText, withPlainText } from '#lib/static-content.js';
	import type { StringsEditor } from '#lib/translations/strings-editor.svelte.js';

	let {
		editor,
		key,
		id,
		label,
		detail,
		original,
		html,
		canEdit,
		sourceLabel,
		lang
	}: {
		editor: StringsEditor;
		key: string;
		id: string;
		label: string;
		/** Where it is, e.g. the component it belongs to. */
		detail?: string | null;
		original: string;
		html: boolean;
		canEdit: boolean;
		/** The original language's name. */
		sourceLabel: string;
		/** The translation's language tag, for spellcheck and screen readers. */
		lang: string;
	} = $props();

	const value = $derived(editor.draft[key] ?? '');
	/** Plain-text editing: the original and the translation are both one element of words. */
	const plain = $derived(!html ? value : plainText(original) !== null ? plainText(value) : null);
	const textOf = (s: string) => (html ? htmlText(s) : s);
	const originalText = $derived(textOf(original));
	const long = $derived((plain ?? value).length > 70 || /\n/.test(plain ?? value));
	const untranslated = $derived(!!original.trim() && value === original);
	const conflict = $derived(key in editor.conflicts);

	function setPlain(text: string) {
		editor.set(key, html ? withPlainText(value || original, text) : text);
	}
</script>

<section class="grid gap-1.5" aria-labelledby="{id}-label">
	<div class="flex flex-wrap items-center gap-1.5">
		<label id="{id}-label" for={id} class="text-sm font-medium">{label}</label>
		{#if detail}<span class="text-xs text-muted-foreground">· {detail}</span>{/if}
		{#if editor.isDirty(key) && !conflict}
			<span class="text-xs text-amber-600 dark:text-amber-400">Edited</span>
		{/if}
	</div>
	<div class="grid gap-1 rounded-md border border-dashed bg-muted/40 px-2.5 py-2">
		<div class="flex items-center gap-2">
			<span class="text-xs font-medium text-muted-foreground">{sourceLabel}</span>
			{#if untranslated}
				<span class="text-xs text-amber-700 dark:text-amber-400">Not translated yet</span>
			{/if}
			{#if canEdit && original && value !== original}
				<Button
					type="button"
					size="xs"
					variant="ghost"
					class="ms-auto"
					aria-label="Copy the {sourceLabel} {label}"
					onclick={() => editor.set(key, original)}
				>
					<Icon name="CopyIcon" />Copy
				</Button>
			{/if}
		</div>
		<p class="text-sm break-words whitespace-pre-wrap">
			{#if originalText}{originalText}{:else}<span class="text-muted-foreground">Empty</span>{/if}
		</p>
	</div>
	{#if !canEdit}
		<p class="text-sm break-words whitespace-pre-wrap" {lang}>{textOf(value) || '—'}</p>
	{:else if plain !== null}
		{#if long}
			<Textarea
				{id}
				{lang}
				rows={3}
				value={plain}
				oninput={(e: Event) => setPlain((e.currentTarget as HTMLTextAreaElement).value)}
			/>
		{:else}
			<Input
				{id}
				{lang}
				value={plain}
				oninput={(e: Event) => setPlain((e.currentTarget as HTMLInputElement).value)}
			/>
		{/if}
	{:else}
		<Textarea
			{id}
			{lang}
			rows={3}
			class="font-mono text-xs"
			{value}
			oninput={(e: Event) => editor.set(key, (e.currentTarget as HTMLTextAreaElement).value)}
		/>
		<p class="text-xs text-muted-foreground">
			This text has formatting or links, so it is edited as HTML. Change the words between the tags
			and keep the tags as they are.
		</p>
	{/if}
	{#if conflict}
		<div
			class="mt-1 grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3"
			role="alert"
		>
			<p class="flex items-center gap-1.5 text-sm font-medium">
				<Icon name="TriangleAlertIcon" class="size-4 text-amber-600" />
				Someone else changed this while you were editing it.
			</p>
			<div class="grid gap-1">
				<span class="text-xs text-muted-foreground">Their version</span>
				<p class="rounded border bg-background p-2 text-sm break-words" {lang}>
					{textOf(editor.conflicts[key])}
				</p>
			</div>
			<div class="flex flex-wrap gap-2">
				<Button
					type="button"
					size="sm"
					variant="outline"
					onclick={() => editor.resolve(key, 'theirs')}
				>
					Use theirs
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					onclick={() => editor.resolve(key, 'mine')}
				>
					Keep mine
				</Button>
			</div>
		</div>
	{/if}
</section>
