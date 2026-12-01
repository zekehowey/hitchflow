<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import FieldValue from '#lib/components/cms/field-value.svelte';
	import StatusBadge from '#lib/components/cms/status-badge.svelte';
	import { fieldType } from '#lib/cms/fields.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { getItem, listCollections } from '#lib/remote/cms.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const itemId = $derived(page.params.itemId!);

	const result = $derived(getItem({ siteId, collectionId, itemId }));
	const data = $derived(result.current);
	// The collection name is usually cached already from the CMS sidebar.
	const collectionName = $derived(
		data?.collection.displayName ??
			listCollections(siteId).current?.collections.find((c) => c.id === collectionId)
				?.displayName ??
			'Collection'
	);

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.collection(siteId, collectionId)],
		() => result.refresh()
	);

	const details = $derived(
		data
			? [
					{ label: 'Created', value: data.item.createdOn },
					{ label: 'Last updated', value: data.item.lastUpdated },
					{ label: 'Last published', value: data.item.lastPublished },
					{ label: 'Copied from Webflow', value: data.item.syncedAt }
				]
			: []
	);
</script>

<PageHeader
	title={data?.item.name || (result.error ? 'Item' : '…')}
	crumbs={[
		{ label: 'CMS', href: `/s/${siteId}/cms` },
		{ label: collectionName, href: `/s/${siteId}/cms/${collectionId}` }
	]}
>
	{#snippet actions()}
		<Badge variant="outline" class="gap-1"><Icon name="LockIcon" class="size-3" />Read-only</Badge>
	{/snippet}
</PageHeader>

<div class="p-4 md:p-6">
	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Item unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/cms/{collectionId}">
					<Icon name="ArrowLeftIcon" />Back to {collectionName}
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
			<Card.Root>
				<Card.Content class="flex flex-col gap-5">
					{#if data}
						{#each data.collection.fields as field, i (field.id)}
							{#if i > 0}<Separator />{/if}
							<section class="grid gap-1.5" aria-labelledby="field-{field.id}">
								<h2 id="field-{field.id}" class="flex items-center gap-1.5 text-sm font-medium">
									<Icon name={fieldType(field).icon} class="size-3.5 text-muted-foreground" />
									{field.displayName}
									{#if field.isRequired}<span class="text-destructive" aria-label="required">
											*
										</span>{/if}
									<span class="ms-auto text-xs font-normal text-muted-foreground">
										{fieldType(field).label}
									</span>
								</h2>
								{#if field.helpText}
									<p class="text-xs text-muted-foreground">{field.helpText}</p>
								{/if}
								<FieldValue
									{field}
									value={data.item.fieldData[field.slug]}
									refs={data.refs}
									{siteId}
								/>
							</section>
						{/each}
					{:else}
						{#each { length: 6 } as _, i (i)}
							{#if i > 0}<Separator />{/if}
							<div class="grid gap-2">
								<Skeleton class="h-4 w-28" />
								<Skeleton class="h-5 w-full max-w-md" />
							</div>
						{/each}
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root class="lg:sticky lg:top-4">
				<Card.Header>
					<Card.Title>Status</Card.Title>
					<Card.Action>
						{#if data}<StatusBadge status={data.item.status} />{:else}<Skeleton
								class="h-5 w-20"
							/>{/if}
					</Card.Action>
				</Card.Header>
				<Card.Content>
					<dl class="grid gap-3 text-sm">
						{#if data}
							{#each details as d (d.label)}
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">{d.label}</dt>
									<dd title={formatDateTime(d.value)}>
										{d.value ? timeAgo(d.value, clock.now) : '—'}
									</dd>
								</div>
							{/each}
							<div class="flex justify-between gap-3">
								<dt class="text-muted-foreground">Item ID</dt>
								<dd><code class="text-xs">{data.item.id}</code></dd>
							</div>
						{:else}
							{#each { length: 5 } as _, i (i)}
								<div class="flex justify-between">
									<Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-16" />
								</div>
							{/each}
						{/if}
					</dl>
				</Card.Content>
			</Card.Root>
		</div>
	{/if}
</div>
