<!-- The right control for a CMS field type. Unknown types fall back to a read-only view. -->
<script lang="ts">
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { NativeSelect, NativeSelectOption } from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import FieldValue from '../field-value.svelte';
	import RichTextEditor from './rich-text-editor.svelte';
	import ImageInput from './image-input.svelte';
	import FileInput from './file-input.svelte';
	import ReferenceInput from './reference-input.svelte';
	import { videoEmbed } from '#lib/cms/fields.js';
	import { optionsOf, referencedCollection, type CmsField } from '#lib/cms/types.js';
	import { slugify } from '#lib/cms/values.js';
	import type { RichTextRules } from '#lib/permissions/policy.js';

	let {
		field,
		value,
		onChange,
		siteId,
		id,
		disabled = false,
		invalid = false,
		names,
		itemName,
		richText,
		onfocus,
		onblur
	}: {
		field: CmsField;
		value: unknown;
		onChange: (value: unknown) => void;
		siteId: string;
		id: string;
		disabled?: boolean;
		invalid?: boolean;
		names: Record<string, { name: string; collectionId: string }>;
		/** The item's current name, for "generate slug". */
		itemName?: string;
		/** Formatting the person may add to rich text. */
		richText?: RichTextRules;
		onfocus?: () => void;
		onblur?: () => void;
	} = $props();

	const text = $derived(
		typeof value === 'string' ? value : value == null ? '' : String(value as never)
	);
	const rules = $derived<Record<string, unknown>>(field.validations ?? {});
	const refCollection = $derived(referencedCollection(field));
	const common = $derived({ id, disabled, onfocus, onblur, 'aria-invalid': invalid || undefined });

	/** datetime-local works in local time; Webflow stores ISO in UTC. */
	function toLocalInput(iso: string) {
		if (!iso) return '';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return '';
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
	}
	const fromInput = (e: Event) => (e.currentTarget as HTMLInputElement).value;
</script>

{#if !field.isEditable}
	<FieldValue {field} {value} refs={names} {siteId} />
{:else if field.type === 'RichText'}
	<RichTextEditor
		rules={richText}
		value={text}
		onChange={(html) => onChange(html)}
		{siteId}
		{id}
		{disabled}
		{onfocus}
		{onblur}
	/>
{:else if field.type === 'Image' || field.type === 'MultiImage'}
	<ImageInput
		{value}
		multiple={field.type === 'MultiImage'}
		{onChange}
		{siteId}
		{id}
		{disabled}
		{onfocus}
		{onblur}
	/>
{:else if field.type === 'File'}
	<FileInput {value} {onChange} {siteId} {id} {disabled} {onfocus} {onblur} />
{:else if refCollection}
	<ReferenceInput
		{value}
		multiple={field.type === 'MultiReference'}
		collectionId={refCollection}
		{names}
		{onChange}
		{siteId}
		{id}
		{disabled}
		{onfocus}
		{onblur}
	/>
{:else if field.type === 'Switch'}
	<Switch
		{id}
		{disabled}
		checked={value === true}
		onCheckedChange={(checked) => onChange(checked)}
		{onfocus}
		{onblur}
	/>
{:else if field.type === 'Option'}
	<NativeSelect
		{...common}
		value={text}
		onchange={(e: Event) => onChange((e.currentTarget as HTMLSelectElement).value || null)}
	>
		<NativeSelectOption value="">None</NativeSelectOption>
		{#each optionsOf(field) as option (option.id)}
			<NativeSelectOption value={option.id}>{option.name}</NativeSelectOption>
		{/each}
	</NativeSelect>
{:else if field.type === 'Number'}
	<Input
		{...common}
		type="number"
		class="max-w-48"
		step={rules.format === 'integer' ? 1 : 'any'}
		value={typeof value === 'number' ? value : ''}
		oninput={(e: Event) => {
			const raw = fromInput(e);
			onChange(raw === '' ? null : Number(raw));
		}}
	/>
{:else if field.type === 'DateTime'}
	<Input
		{...common}
		type="datetime-local"
		class="max-w-64"
		value={toLocalInput(text)}
		onchange={(e: Event) => {
			const raw = fromInput(e);
			onChange(raw ? new Date(raw).toISOString() : null);
		}}
	/>
{:else if field.type === 'Color'}
	<div class="flex items-center gap-2">
		<input
			type="color"
			class="size-9 cursor-pointer rounded-md border bg-transparent p-1 disabled:cursor-not-allowed"
			aria-label="{field.displayName} picker"
			value={/^#[0-9a-f]{6}$/i.test(text) ? text : '#000000'}
			{disabled}
			oninput={(e) => onChange(e.currentTarget.value)}
		/>
		<Input
			{...common}
			class="max-w-32 font-mono"
			value={text}
			placeholder="#000000"
			oninput={(e: Event) => onChange(fromInput(e) || null)}
		/>
	</div>
{:else if field.type === 'Email' || field.type === 'Phone' || field.type === 'Link' || field.type === 'VideoLink'}
	{@const type = field.type === 'Email' ? 'email' : field.type === 'Phone' ? 'tel' : 'url'}
	<Input
		{...common}
		{type}
		value={text}
		placeholder={type === 'url' ? 'https://' : ''}
		oninput={(e: Event) => onChange(fromInput(e) || null)}
	/>
	{#if field.type === 'VideoLink' && videoEmbed(text)}
		<iframe
			src={videoEmbed(text)}
			title={field.displayName}
			class="mt-2 aspect-video w-full max-w-md rounded-md border"
			allow="encrypted-media; picture-in-picture"
			allowfullscreen
			loading="lazy"
		></iframe>
	{/if}
{:else if field.slug === 'slug'}
	<div class="flex gap-2">
		<Input
			{...common}
			class="font-mono"
			value={text}
			oninput={(e: Event) => onChange(fromInput(e))}
		/>
		{#if !disabled && itemName}
			<Button
				type="button"
				variant="outline"
				size="sm"
				class="h-9 shrink-0"
				title="Make the slug from the name"
				onclick={() => onChange(slugify(itemName))}
			>
				<Icon name="RefreshCwIcon" />From name
			</Button>
		{/if}
	</div>
{:else if field.type === 'PlainText' && rules.singleLine === false}
	<Textarea
		{...common}
		value={text}
		maxlength={typeof rules.maxLength === 'number' ? rules.maxLength : undefined}
		class="min-h-24"
		oninput={(e: Event) => onChange((e.currentTarget as HTMLTextAreaElement).value)}
	/>
{:else if field.type === 'PlainText'}
	<Input
		{...common}
		value={text}
		maxlength={typeof rules.maxLength === 'number' ? rules.maxLength : undefined}
		oninput={(e: Event) => onChange(fromInput(e))}
	/>
{:else}
	<FieldValue {field} {value} refs={names} {siteId} />
{/if}
