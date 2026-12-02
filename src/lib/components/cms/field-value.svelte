<!-- A read-only view of one CMS field value. -->
<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import Icon from '#lib/components/icon.svelte';
	import RichText from './rich-text.svelte';
	import { imagesOf, isColor, isEmpty, videoEmbed, webUrl } from '#lib/cms/fields.js';
	import { optionsOf, referencedCollection, type CmsField } from '#lib/cms/types.js';
	import { formatDate, formatDateTime } from '#lib/time.js';

	let {
		field,
		value,
		refs,
		siteId
	}: {
		field: CmsField;
		value: unknown;
		refs: Record<string, { name: string; collectionId: string }>;
		siteId: string;
	} = $props();

	const text = $derived(
		typeof value === 'string'
			? value
			: typeof value === 'number' || typeof value === 'boolean'
				? String(value)
				: ''
	);
	const refIds = $derived(
		(Array.isArray(value) ? value : [value]).filter(
			(v): v is string => typeof v === 'string' && !!v
		)
	);
	const fileUrl = $derived(
		value && typeof value === 'object' && 'url' in value && typeof value.url === 'string'
			? value.url
			: text
	);
	const fileHref = $derived(webUrl(fileUrl));
	const textHref = $derived(webUrl(text));
	const isDateOnly = $derived(/T00:00:00(\.000)?Z$/.test(text));
</script>

{#if isEmpty(value)}
	<span class="text-sm text-muted-foreground">Empty</span>
{:else if field.type === 'RichText'}
	<RichText html={text} />
{:else if field.type === 'Image' || field.type === 'MultiImage'}
	<div class="flex flex-wrap gap-2">
		{#each imagesOf(value) as image, i (image.fileId ?? i)}
			<a
				href={webUrl(image.url)}
				target="_blank"
				rel="noreferrer"
				class="block overflow-hidden rounded-md border bg-muted"
			>
				<img
					src={image.url}
					alt={image.alt ?? ''}
					loading="lazy"
					class="h-28 w-auto max-w-56 object-cover"
				/>
			</a>
		{/each}
	</div>
{:else if field.type === 'VideoLink'}
	{@const embed = videoEmbed(text)}
	{#if embed}
		<iframe
			src={embed}
			title={field.displayName}
			class="aspect-video w-full max-w-md rounded-md border"
			allow="encrypted-media; picture-in-picture"
			allowfullscreen
			loading="lazy"
		></iframe>
	{/if}
	{#if textHref}
		<a
			href={textHref}
			target="_blank"
			rel="noreferrer"
			class="text-sm break-all underline-offset-4 hover:underline"
		>
			{text}
		</a>
	{:else}
		<span class="text-sm break-all">{text}</span>
	{/if}
{:else if field.type === 'Link' || field.type === 'File'}
	{#if fileHref}
		<a
			href={fileHref}
			target="_blank"
			rel="noreferrer"
			class="inline-flex items-center gap-1 text-sm break-all underline-offset-4 hover:underline"
		>
			{fileUrl}<Icon name="ExternalLinkIcon" class="size-3.5 shrink-0" />
		</a>
	{:else}
		<span class="text-sm break-all">{fileUrl}</span>
	{/if}
{:else if field.type === 'Email'}
	<a href="mailto:{text}" class="text-sm underline-offset-4 hover:underline">{text}</a>
{:else if field.type === 'Phone'}
	<a href="tel:{text}" class="text-sm underline-offset-4 hover:underline">{text}</a>
{:else if field.type === 'DateTime'}
	<span class="text-sm">{isDateOnly ? formatDate(text) : formatDateTime(text)}</span>
{:else if field.type === 'Switch'}
	<Badge variant={value ? 'secondary' : 'outline'}>{value ? 'On' : 'Off'}</Badge>
{:else if field.type === 'Color'}
	<span class="inline-flex items-center gap-2 text-sm">
		{#if isColor(text)}
			<span class="size-5 rounded border" style:background={text.trim()}></span>
		{/if}
		<code class="text-xs">{text}</code>
	</span>
{:else if field.type === 'Option'}
	<Badge variant="secondary">
		{optionsOf(field).find((o) => o.id === value)?.name ?? text}
	</Badge>
{:else if referencedCollection(field)}
	<div class="flex flex-wrap gap-1.5">
		{#each refIds as id (id)}
			{@const ref = refs[id]}
			{#if ref}
				<Badge variant="secondary" href="/s/{siteId}/cms/{ref.collectionId}/{id}">{ref.name}</Badge>
			{:else}
				<Badge variant="outline" title="Not in Hitchflow's copy yet">{id}</Badge>
			{/if}
		{/each}
	</div>
{:else if field.type === 'PlainText' || field.type === 'Number'}
	<p class="text-sm whitespace-pre-wrap">{text}</p>
{:else}
	<pre class="overflow-x-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(
			value,
			null,
			2
		)}</pre>
{/if}
