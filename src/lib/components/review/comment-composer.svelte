<script lang="ts">
	import type { Snippet } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { formatBytes } from '#lib/review/upload.js';
	import type { ReviewAttachment, ReviewPerson } from '#lib/review/types.js';

	let {
		value = $bindable(''),
		attachments = $bindable([]),
		mentions = $bindable([]),
		id,
		placeholder,
		rows = 2,
		required = false,
		people = [],
		upload,
		submit,
		footer
	}: {
		value: string;
		attachments: ReviewAttachment[];
		mentions: string[];
		id?: string;
		placeholder: string;
		rows?: number;
		required?: boolean;
		/** People who can be @mentioned (the team only). */
		people?: ReviewPerson[];
		upload?: (file: File) => Promise<ReviewAttachment>;
		/** Cmd/Ctrl+Enter. */
		submit: () => void;
		/** Extra controls before the submit button. */
		footer: Snippet;
	} = $props();

	let ref = $state<HTMLTextAreaElement | null>(null);
	let fileInput = $state<HTMLInputElement | null>(null);
	let uploading = $state(0);
	let query = $state<string | null>(null);
	let active = $state(0);

	const matches = $derived(
		query === null
			? []
			: people
					.filter(
						(p) =>
							p.name.toLowerCase().includes(query!.toLowerCase()) ||
							(!!p.email && p.email.toLowerCase().startsWith(query!.toLowerCase()))
					)
					.slice(0, 6)
	);

	/** The "@name" being typed just before the caret, if any. */
	function detect() {
		if (!ref || !people.length) return;
		const before = value.slice(0, ref.selectionStart ?? value.length);
		const m = /(?:^|\s)@([\p{L}\p{N}._-]{0,30})$/u.exec(before);
		query = m ? m[1] : null;
		active = 0;
	}

	function pick(person: ReviewPerson) {
		if (!ref) return;
		const caret = ref.selectionStart ?? value.length;
		const before = value.slice(0, caret).replace(/@([\p{L}\p{N}._-]{0,30})$/u, `@${person.name} `);
		value = before + value.slice(caret);
		if (!mentions.includes(person.id)) mentions = [...mentions, person.id];
		query = null;
		queueMicrotask(() => {
			ref?.focus();
			ref?.setSelectionRange(before.length, before.length);
		});
	}

	function onkeydown(event: KeyboardEvent) {
		if (matches.length) {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				const step = event.key === 'ArrowDown' ? 1 : -1;
				active = (active + step + matches.length) % matches.length;
				return;
			}
			if (event.key === 'Enter' || event.key === 'Tab') {
				event.preventDefault();
				pick(matches[active]);
				return;
			}
			if (event.key === 'Escape') {
				query = null;
				return;
			}
		}
		if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			submit();
		}
	}

	async function addFiles(files: FileList | null) {
		if (!files || !upload) return;
		for (const file of files) {
			if (attachments.length >= 10) {
				toast.error('Up to 10 files per comment.');
				break;
			}
			uploading++;
			try {
				attachments = [...attachments, await upload(file)];
			} catch (e) {
				toast.error(e instanceof Error ? e.message : 'The upload failed.');
			} finally {
				uploading--;
			}
		}
		if (fileInput) fileInput.value = '';
	}
</script>

<div class="relative flex flex-col gap-2">
	<Textarea
		bind:ref
		bind:value
		{id}
		{placeholder}
		{rows}
		{required}
		oninput={detect}
		onclick={detect}
		{onkeydown}
		onblur={() => setTimeout(() => (query = null), 150)}
		aria-autocomplete={people.length ? 'list' : undefined}
	/>
	{#if matches.length}
		<ul
			class="absolute top-full z-20 mt-1 w-64 overflow-hidden rounded-md border bg-popover p-1 text-sm shadow-md"
			role="listbox"
			aria-label="Mention someone"
		>
			{#each matches as person, i (person.id)}
				<li role="option" aria-selected={i === active}>
					<button
						type="button"
						class={[
							'flex w-full flex-col rounded px-2 py-1 text-start',
							i === active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted'
						]}
						onmousedown={(e) => {
							e.preventDefault();
							pick(person);
						}}
					>
						<span>{person.name}</span>
						{#if person.email}
							<span class="text-xs text-muted-foreground">{person.email}</span>
						{/if}
					</button>
				</li>
			{/each}
		</ul>
	{/if}
	{#if attachments.length || uploading}
		<ul class="flex flex-wrap gap-1.5" aria-label="Attached files">
			{#each attachments as file (file.key)}
				<li
					class="flex items-center gap-1 rounded-md border bg-muted/50 py-0.5 ps-2 pe-0.5 text-xs"
				>
					<Icon name="PaperclipIcon" class="size-3" />
					<span class="max-w-40 truncate">{file.name}</span>
					<span class="text-muted-foreground">{formatBytes(file.size)}</span>
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={`Remove ${file.name}`}
						onclick={() => (attachments = attachments.filter((a) => a.key !== file.key))}
					>
						<Icon name="XIcon" />
					</Button>
				</li>
			{/each}
			{#if uploading}
				<li class="flex items-center gap-1 px-2 py-0.5 text-xs text-muted-foreground">
					<Icon name="Loader2Icon" class="size-3 animate-spin" /> Uploading…
				</li>
			{/if}
		</ul>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		{#if upload}
			<input
				bind:this={fileInput}
				type="file"
				multiple
				class="hidden"
				onchange={(e) => addFiles(e.currentTarget.files)}
			/>
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				aria-label="Attach files"
				onclick={() => fileInput?.click()}
			>
				<Icon name="PaperclipIcon" />
			</Button>
		{/if}
		{@render footer()}
	</div>
</div>
