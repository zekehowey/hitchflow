<!-- Webflow rich text. Figures, embeds and components are kept exactly (see #lib/cms/rich-text). -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { Editor } from '@tiptap/core';
	import { toast } from 'svelte-sonner';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { imageFigure, richTextExtensions } from '#lib/cms/rich-text.js';
	import { uploadFile } from '#lib/cms/upload.js';
	import { errorMessage } from '#lib/errors.js';
	import { cn } from '#lib/utils.js';
	import type { IconName } from '#lib/icons/names.js';
	import type { RichTextRules } from '#lib/permissions/policy.js';

	let {
		value,
		onChange,
		siteId,
		id,
		disabled = false,
		onfocus,
		onblur,
		rules = { headings: true, images: true, embeds: true }
	}: {
		/** Formatting this person may add (from their role). */
		rules?: RichTextRules;
		value: string;
		onChange: (html: string) => void;
		siteId: string;
		id?: string;
		disabled?: boolean;
		onfocus?: () => void;
		onblur?: () => void;
	} = $props();

	let element: HTMLDivElement;
	let editor = $state.raw<Editor | null>(null);
	/** Bumped on every transaction so toolbar states re-read the editor. */
	let version = $state(0);
	let lastEmitted = '';
	/** The editor's own rendering of the last value given to it: equal means "not edited". */
	let pristineHtml = '';
	let uploading = $state(false);
	let fileInput = $state<HTMLInputElement>();

	onMount(() => {
		lastEmitted = value ?? '';
		const instance = new Editor({
			element,
			extensions: richTextExtensions(),
			content: value ?? '',
			editable: !disabled,
			editorProps: {
				attributes: {
					class: 'cms-rich-text min-h-40 px-3 py-2 outline-none',
					...(id ? { id } : {}),
					'aria-multiline': 'true',
					role: 'textbox'
				}
			},
			onTransaction: () => version++,
			onUpdate: ({ editor: e }) => {
				const html = e.getHTML();
				// Tiptap tidies HTML as it reads it; until someone really changes something, keep
				// reporting the original value so the field isn't marked as edited.
				lastEmitted = html === pristineHtml ? (value ?? '') : html;
				onChange(lastEmitted);
			},
			onFocus: () => onfocus?.(),
			onBlur: () => onblur?.()
		});
		pristineHtml = instance.getHTML();
		editor = instance;
		return () => instance.destroy();
	});

	// Someone else's save (or "use theirs") replaced the value: show it without emitting a change.
	$effect(() => {
		const next = value ?? '';
		if (editor && next !== lastEmitted) {
			lastEmitted = next;
			editor.commands.setContent(next, { emitUpdate: false });
			pristineHtml = editor.getHTML();
		}
	});
	// Without `false`, setEditable emits an update, which would mark the field as edited.
	$effect(() => editor?.setEditable(!disabled, false));

	const active = (name: string, attrs?: Record<string, unknown>) => {
		void version;
		return editor?.isActive(name, attrs) ?? false;
	};
	const blockType = $derived.by(() => {
		void version;
		for (const level of [1, 2, 3, 4, 5, 6]) if (active('heading', { level })) return `h${level}`;
		if (active('blockquote')) return 'quote';
		return 'p';
	});

	function setBlock(type: string) {
		const chain = editor?.chain().focus();
		if (!chain) return;
		if (type === 'p') chain.setParagraph().run();
		else if (type === 'quote') chain.setParagraph().toggleBlockquote().run();
		else chain.setHeading({ level: Number(type.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
	}

	let linkOpen = $state(false);
	let linkUrl = $state('');
	let linkNewTab = $state(false);
	function openLink(open: boolean) {
		linkOpen = open;
		if (!open || !editor) return;
		const attrs = editor.getAttributes('link') as { href?: string; target?: string };
		linkUrl = attrs.href ?? '';
		linkNewTab = attrs.target === '_blank';
	}
	function applyLink(event: SubmitEvent) {
		event.preventDefault();
		const href = linkUrl.trim();
		const chain = editor?.chain().focus().extendMarkRange('link');
		if (!chain) return;
		if (!href) chain.unsetLink().run();
		else chain.setLink({ href, target: linkNewTab ? '_blank' : null }).run();
		linkOpen = false;
	}

	async function insertImage(file: File) {
		uploading = true;
		try {
			const { url } = await uploadFile(siteId, file);
			editor
				?.chain()
				.focus()
				.insertContent({ type: 'webflowBlock', attrs: { html: imageFigure(url) } })
				.run();
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			uploading = false;
		}
	}
</script>

{#snippet tool(label: string, icon: IconName, pressed: boolean, run: () => void)}
	<Button
		type="button"
		variant="ghost"
		size="icon-sm"
		aria-label={label}
		title={label}
		aria-pressed={pressed}
		class={cn(pressed && 'bg-muted text-foreground')}
		{disabled}
		onclick={run}
	>
		<Icon name={icon} />
	</Button>
{/snippet}

<div
	class={cn(
		'rounded-md border bg-background focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
		disabled && 'opacity-70'
	)}
>
	<div
		class="flex flex-wrap items-center gap-0.5 border-b p-1"
		role="toolbar"
		aria-label="Formatting"
	>
		<select
			class="h-8 rounded-md bg-transparent px-2 text-sm hover:bg-muted"
			aria-label="Text style"
			value={blockType}
			{disabled}
			onchange={(e) => setBlock(e.currentTarget.value)}
		>
			<option value="p">Paragraph</option>
			{#if rules.headings || blockType.startsWith('h')}
				{#each [1, 2, 3, 4, 5, 6] as level (level)}
					<option value="h{level}" disabled={!rules.headings}>Heading {level}</option>
				{/each}
			{/if}
			<option value="quote">Quote</option>
		</select>
		<Separator orientation="vertical" class="mx-1 data-vertical:h-5 data-vertical:self-auto" />
		{@render tool('Bold', 'BoldIcon', active('bold'), () =>
			editor?.chain().focus().toggleBold().run()
		)}
		{@render tool('Italic', 'ItalicIcon', active('italic'), () =>
			editor?.chain().focus().toggleItalic().run()
		)}
		{@render tool('Superscript', 'SuperscriptIcon', active('superscript'), () =>
			editor?.chain().focus().toggleSuperscript().run()
		)}
		{@render tool('Subscript', 'SubscriptIcon', active('subscript'), () =>
			editor?.chain().focus().toggleSubscript().run()
		)}
		<Popover.Root open={linkOpen} onOpenChange={openLink}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label="Link"
						title="Link"
						aria-pressed={active('link')}
						class={cn(active('link') && 'bg-muted text-foreground')}
						{disabled}
					>
						<Icon name="LinkIcon" />
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content class="w-80">
				<form class="grid gap-3" onsubmit={applyLink}>
					<Label for="{id}-link">Link address</Label>
					<Input id="{id}-link" type="url" placeholder="https://" bind:value={linkUrl} />
					<div class="flex items-center gap-2">
						<Checkbox id="{id}-tab" bind:checked={linkNewTab} />
						<Label for="{id}-tab" class="font-normal">Open in a new tab</Label>
					</div>
					<div class="flex justify-end gap-2">
						{#if active('link')}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onclick={() => {
									editor?.chain().focus().extendMarkRange('link').unsetLink().run();
									linkOpen = false;
								}}
							>
								<Icon name="UnlinkIcon" />Remove
							</Button>
						{/if}
						<Button type="submit" size="sm">Apply</Button>
					</div>
				</form>
			</Popover.Content>
		</Popover.Root>
		<Separator orientation="vertical" class="mx-1 data-vertical:h-5 data-vertical:self-auto" />
		{@render tool('Bulleted list', 'ListIcon', active('bulletList'), () =>
			editor?.chain().focus().toggleBulletList().run()
		)}
		{@render tool('Numbered list', 'ListOrderedIcon', active('orderedList'), () =>
			editor?.chain().focus().toggleOrderedList().run()
		)}
		{@render tool('Quote', 'QuoteIcon', active('blockquote'), () =>
			editor?.chain().focus().toggleBlockquote().run()
		)}
		{#if rules.images}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				aria-label="Insert image"
				title="Insert image"
				disabled={disabled || uploading}
				onclick={() => fileInput?.click()}
			>
				{#if uploading}<Spinner />{:else}<Icon name="ImageIcon" />{/if}
			</Button>
		{/if}
		<input
			bind:this={fileInput}
			type="file"
			accept="image/*"
			class="hidden"
			onchange={(e) => {
				const file = e.currentTarget.files?.[0];
				e.currentTarget.value = '';
				if (file) void insertImage(file);
			}}
		/>
		<div class="ms-auto flex">
			{@render tool('Undo', 'Undo2Icon', false, () => editor?.chain().focus().undo().run())}
			{@render tool('Redo', 'Redo2Icon', false, () => editor?.chain().focus().redo().run())}
		</div>
	</div>
	<div bind:this={element}></div>
</div>
