<!-- Reference and MultiReference fields: search the referenced collection's items. -->
<script lang="ts">
	import * as Command from '#lib/components/ui/command/index.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import StatusBadge from '../status-badge.svelte';
	import { searchItems } from '#lib/remote/cms.remote.js';

	let {
		value,
		multiple = false,
		collectionId,
		names,
		onChange,
		siteId,
		id,
		disabled = false,
		onfocus,
		onblur
	}: {
		value: unknown;
		multiple?: boolean;
		collectionId: string;
		/** Known names by item id (from the item's references), filled as people pick. */
		names: Record<string, { name: string; collectionId: string }>;
		onChange: (value: string | string[] | null) => void;
		siteId: string;
		id?: string;
		disabled?: boolean;
		onfocus?: () => void;
		onblur?: () => void;
	} = $props();

	const selected = $derived(
		(Array.isArray(value) ? value : value ? [value] : []).filter(
			(v): v is string => typeof v === 'string' && !!v
		)
	);
	let open = $state(false);
	let search = $state('');
	let debounced = $state('');
	let timer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const next = search;
		clearTimeout(timer);
		timer = setTimeout(() => (debounced = next), 150);
	});
	const results = $derived(open ? searchItems({ siteId, collectionId, search: debounced }) : null);

	// Names for picks made elsewhere (someone else's save) that we haven't seen yet.
	const unknown = $derived(selected.filter((s) => !names[s] && !picked[s]));
	const looked = $derived(
		unknown.length ? searchItems({ siteId, collectionId, ids: unknown }) : null
	);
	/** Names learned from picks in this session. */
	let picked = $state<Record<string, string>>({});
	const nameOf = (itemId: string) =>
		picked[itemId] ??
		names[itemId]?.name ??
		looked?.current?.find((r) => r.id === itemId)?.name ??
		'Loading…';

	function pick(item: { id: string; name: string }) {
		picked[item.id] = item.name;
		if (multiple) {
			onChange(
				selected.includes(item.id) ? selected.filter((s) => s !== item.id) : [...selected, item.id]
			);
		} else {
			onChange(item.id);
			open = false;
		}
	}
</script>

<div
	class="flex flex-wrap items-center gap-1.5"
	onfocusin={onfocus}
	onfocusout={onblur}
	role="group"
>
	{#each selected as itemId (itemId)}
		<Badge variant="secondary" class="gap-1 pe-1">
			<a href="/s/{siteId}/cms/{collectionId}/{itemId}" class="hover:underline">{nameOf(itemId)}</a>
			{#if !disabled}
				<button
					type="button"
					class="rounded-sm p-0.5 hover:bg-foreground/10"
					aria-label="Remove {nameOf(itemId)}"
					onclick={() => onChange(multiple ? selected.filter((s) => s !== itemId) : null)}
				>
					<Icon name="XIcon" class="size-3" />
				</button>
			{/if}
		</Badge>
	{/each}
	{#if !disabled}
		<Popover.Root bind:open>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} {id} type="button" variant="outline" size="sm">
						{#if multiple || !selected.length}<Icon name="PlusIcon" />{/if}
						{multiple ? 'Add' : selected.length ? 'Change' : 'Choose'}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content class="w-80 p-0" align="start">
				<Command.Root shouldFilter={false}>
					<Command.Input placeholder="Search items…" bind:value={search} />
					<Command.List>
						{#if results?.current}
							<Command.Empty>No items match.</Command.Empty>
							{#each results.current as item (item.id)}
								<Command.Item value={item.id} onSelect={() => pick(item)}>
									<Icon
										name="CheckIcon"
										class="size-4 {selected.includes(item.id) ? '' : 'invisible'}"
									/>
									<span class="truncate">{item.name}</span>
									<StatusBadge status={item.status} class="ms-auto" />
								</Command.Item>
							{/each}
						{:else}
							<Command.Loading>Searching…</Command.Loading>
						{/if}
					</Command.List>
				</Command.Root>
			</Popover.Content>
		</Popover.Root>
	{/if}
	{#if disabled && selected.length === 0}
		<span class="text-sm text-muted-foreground">Empty</span>
	{/if}
</div>
