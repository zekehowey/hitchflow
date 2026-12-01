<!-- Field rules, item filter, quota and rich text limits for one collection rule. -->
<script lang="ts">
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { fieldType } from '#lib/cms/fields.js';
	import { optionsOf, type CmsField } from '#lib/cms/types.js';
	import type { CollectionRule, FieldMode } from '#lib/permissions/policy.js';

	let {
		rule = $bindable(),
		fields
	}: {
		rule: CollectionRule;
		/** The collection's fields; empty for the "every other collection" rule. */
		fields: CmsField[];
	} = $props();

	const scope = $derived(rule.items[0]?.kind ?? 'all');
	const match = $derived(rule.items.find((s) => s.kind === 'match'));
	const matchable = $derived(
		fields.filter((f) =>
			['PlainText', 'Option', 'Reference', 'MultiReference', 'Email', 'Switch'].includes(f.type)
		)
	);
	const matchField = $derived(
		fields.find((f) => match?.kind === 'match' && f.slug === match.field)
	);

	function setScope(kind: string) {
		if (kind === 'all') rule.items = [{ kind: 'all' }];
		else if (kind === 'own') rule.items = [{ kind: 'own' }];
		else rule.items = [{ kind: 'match', field: matchable[0]?.slug ?? 'name', value: '' }];
	}
	function setMatch(patch: { field?: string; value?: string }) {
		const current =
			match?.kind === 'match' ? match : { kind: 'match' as const, field: '', value: '' };
		rule.items = [{ ...current, ...patch }];
	}
	const mode = (slug: string): FieldMode =>
		rule.fields[slug] ?? (rule.access === 'edit' ? 'edit' : 'read');
	function setMode(slug: string, next: FieldMode) {
		const fallback = rule.access === 'edit' ? 'edit' : 'read';
		if (next === fallback) {
			const { [slug]: _drop, ...rest } = rule.fields;
			rule.fields = rest;
		} else rule.fields = { ...rule.fields, [slug]: next };
	}
</script>

<div class="flex flex-col gap-6 px-4 pb-6">
	<section class="grid gap-2">
		<h3 class="text-sm font-medium">Which items</h3>
		<NativeSelect.Root
			value={scope}
			onchange={(e: Event) => setScope((e.currentTarget as HTMLSelectElement).value)}
		>
			<NativeSelect.Option value="all">All items</NativeSelect.Option>
			<NativeSelect.Option value="own">Only items they created in Hitchflow</NativeSelect.Option>
			{#if fields.length}
				<NativeSelect.Option value="match">Items where a field matches…</NativeSelect.Option>
			{/if}
		</NativeSelect.Root>
		{#if match?.kind === 'match'}
			<div class="grid gap-2 sm:grid-cols-2">
				<NativeSelect.Root
					value={match.field}
					aria-label="Field to match"
					onchange={(e: Event) =>
						setMatch({ field: (e.currentTarget as HTMLSelectElement).value, value: '' })}
				>
					{#each matchable as f (f.slug)}
						<NativeSelect.Option value={f.slug}>{f.displayName}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
				{#if matchField?.type === 'Option'}
					<NativeSelect.Root
						value={match.value}
						aria-label="Value"
						onchange={(e: Event) =>
							setMatch({ value: (e.currentTarget as HTMLSelectElement).value })}
					>
						<NativeSelect.Option value="">Choose…</NativeSelect.Option>
						{#each optionsOf(matchField) as o (o.id)}
							<NativeSelect.Option value={o.id}>{o.name}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				{:else if matchField?.type === 'Switch'}
					<NativeSelect.Root
						value={match.value}
						aria-label="Value"
						onchange={(e: Event) =>
							setMatch({ value: (e.currentTarget as HTMLSelectElement).value })}
					>
						<NativeSelect.Option value="1">On</NativeSelect.Option>
						<NativeSelect.Option value="0">Off</NativeSelect.Option>
					</NativeSelect.Root>
				{:else}
					<Input
						aria-label="Value"
						placeholder={matchField?.type?.includes('Reference') ? 'Referenced item ID' : 'Value'}
						value={match.value}
						oninput={(e: Event) => setMatch({ value: (e.currentTarget as HTMLInputElement).value })}
					/>
				{/if}
			</div>
			<p class="text-xs text-muted-foreground">
				For a reference field, paste the referenced item's ID (shown on the item's page in the CMS).
			</p>
		{/if}
	</section>

	<section class="grid gap-2">
		<Label for="max-items" class="text-sm font-medium">Most items they may create</Label>
		<Input
			id="max-items"
			type="number"
			min="0"
			class="max-w-40"
			placeholder="No limit"
			value={rule.maxItems ?? ''}
			oninput={(e: Event) => {
				const raw = (e.currentTarget as HTMLInputElement).value;
				rule.maxItems = raw === '' ? null : Math.max(0, Math.floor(Number(raw)));
			}}
		/>
	</section>

	<section class="grid gap-2">
		<h3 class="text-sm font-medium">Rich text they may add</h3>
		{#each [['headings', 'Headings'], ['images', 'Images'], ['embeds', 'Embeds and custom code']] as [key, label] (key)}
			<div class="flex items-center gap-2">
				<Checkbox
					id="rt-{key}"
					checked={rule.richText[key as 'headings']}
					onCheckedChange={(v) => (rule.richText = { ...rule.richText, [key]: v === true })}
				/>
				<Label for="rt-{key}" class="font-normal">{label}</Label>
			</div>
		{/each}
		<p class="text-xs text-muted-foreground">
			What's already in an item stays; this limits what they add.
		</p>
	</section>

	{#if fields.length}
		<Separator />
		<section class="grid gap-2">
			<h3 class="text-sm font-medium">Fields</h3>
			<p class="text-xs text-muted-foreground">
				Hidden fields never reach their browser. Read-only fields are shown but can't be changed.
			</p>
			{#each fields as f (f.id)}
				<div class="flex items-center gap-2">
					<Icon name={fieldType(f).icon} class="size-3.5 shrink-0 text-muted-foreground" />
					<span class="min-w-0 flex-1 truncate text-sm">{f.displayName}</span>
					<NativeSelect.Root
						size="sm"
						value={mode(f.slug)}
						aria-label="{f.displayName} access"
						onchange={(e: Event) =>
							setMode(f.slug, (e.currentTarget as HTMLSelectElement).value as FieldMode)}
					>
						{#if f.slug !== 'name'}<NativeSelect.Option value="hidden">
								Hidden
							</NativeSelect.Option>{/if}
						<NativeSelect.Option value="read">Read-only</NativeSelect.Option>
						{#if rule.access === 'edit'}<NativeSelect.Option value="edit">
								Editable
							</NativeSelect.Option>{/if}
					</NativeSelect.Root>
				</div>
			{/each}
		</section>
	{/if}
</div>
