<script lang="ts">
	import { onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { parseCsv, toCsv } from '#lib/cms/csv.js';
	import { importable } from '#lib/cms/csv-values.js';
	import { fieldType } from '#lib/cms/fields.js';
	import type { CmsField } from '#lib/cms/types.js';
	import { getCollection } from '#lib/remote/cms.remote.js';
	import { previewImport, runImport, type ImportOutcome } from '#lib/remote/cms-csv.remote.js';

	const MAX_ROWS = 10_000;
	const MAX_BYTES = 50 * 1024 * 1024;
	const PREVIEW_BATCH = 1000;
	const IMPORT_BATCH = 100;
	const ID = '_id';

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const collection = $derived(getCollection({ siteId, collectionId }));
	const data = $derived(collection.current);
	const rights = $derived(data?.rights);
	const targets = $derived(
		(data?.fields ?? []).filter((f) => importable(f) && data?.modes[f.slug] === 'edit')
	);
	const back = $derived(`/s/${siteId}/cms/${collectionId}`);

	// The file.
	let fileName = $state('');
	let header = $state<string[]>([]);
	let rows = $state.raw<string[][]>([]);
	let columns = $state<(string | null)[]>([]);

	// Settings.
	type Mode = 'upsert' | 'create' | 'update';
	let mode = $state<Mode>('upsert');
	let blanks = $state<'keep' | 'clear'>('keep');
	let saveAs = $state<'draft' | 'queue'>('draft');

	$effect(() => {
		// Roles that can only create, or only edit, get the one mode that fits.
		if (rights && !rights.create) mode = 'update';
		else if (rights && !rights.edit) mode = 'create';
	});

	const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
	function autoMap(names: string[], fields: CmsField[]): (string | null)[] {
		const used: string[] = [];
		return names.map((name) => {
			const n = norm(name);
			if (!n) return null;
			if ((n === 'itemid' || n === 'id') && !used.includes(ID)) {
				used.push(ID);
				return ID;
			}
			const field =
				fields.find((f) => norm(f.displayName) === n && !used.includes(f.slug)) ??
				fields.find((f) => norm(f.slug) === n && !used.includes(f.slug));
			if (!field) return null;
			used.push(field.slug);
			return field.slug;
		});
	}

	async function pick(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (file.size > MAX_BYTES) {
			toast.error('That file is larger than 50 MB. Split it into smaller files.');
			return;
		}
		const parsed = parseCsv(await file.text());
		if (parsed.length < 2) {
			toast.error('That file has no rows under its header row.');
			return;
		}
		if (parsed.length - 1 > MAX_ROWS) {
			toast.error(`That file has ${parsed.length - 1} rows. Import at most ${MAX_ROWS} at a time.`);
			return;
		}
		fileName = file.name;
		header = parsed[0].map((h) => h.trim());
		rows = parsed.slice(1);
		columns = autoMap(header, targets);
		reset();
	}

	function setColumn(i: number, target: string) {
		const value = target || null;
		// One column per field: picking a field another column had moves it here.
		columns = columns.map((c, j) => (j === i ? value : c === value && value ? null : c));
		reset();
	}

	/** A sample value from a column, for the mapping table. */
	const sample = (i: number) =>
		rows
			.find((r) => r[i]?.trim())
			?.[i]?.trim()
			.slice(0, 80) ?? '';

	const mapped = $derived(columns.filter((c) => c && c !== ID) as string[]);
	const hasKey = $derived(columns.includes(ID) || columns.includes('slug'));
	const settings = $derived({ mode, blanks });

	// ------------------------------------------------------------------- preview and import
	type Preview = Awaited<ReturnType<typeof previewImport>>[number];
	let preview = $state.raw<Preview[] | null>(null);
	let results = $state.raw<ImportOutcome[] | null>(null);
	let busy = $state<'preview' | 'import' | null>(null);
	let done = $state(0);
	let stopped = false;
	onDestroy(() => (stopped = true));

	function reset() {
		preview = null;
		results = null;
	}
	$effect(() => {
		void settings;
		reset();
	});

	const payload = (from: number, to: number) => ({
		siteId,
		collectionId,
		columns,
		rows: rows.slice(from, to).map((cells, k) => ({ line: from + k + 2, cells })),
		mode,
		blanks
	});

	async function check() {
		busy = 'preview';
		done = 0;
		stopped = false;
		const out: Preview[] = [];
		try {
			for (let i = 0; i < rows.length && !stopped; i += PREVIEW_BATCH) {
				out.push(...(await previewImport(payload(i, i + PREVIEW_BATCH))));
				done = Math.min(rows.length, i + PREVIEW_BATCH);
			}
			preview = out;
			filter = counts(out).error ? 'error' : 'all';
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = null;
		}
	}

	async function run() {
		busy = 'import';
		done = 0;
		stopped = false;
		const out: ImportOutcome[] = [];
		try {
			for (let i = 0; i < rows.length && !stopped; i += IMPORT_BATCH) {
				out.push(
					...(await runImport({ ...payload(i, i + IMPORT_BATCH), draft: saveAs === 'draft' }))
				);
				done = Math.min(rows.length, i + IMPORT_BATCH);
				results = [...out];
			}
			const c = counts(out);
			if (c.error)
				toast.warning(`Imported with ${c.error} ${c.error === 1 ? 'problem' : 'problems'}.`);
			else toast.success(`Imported ${c.created + c.updated} items.`);
			filter = c.error ? 'error' : 'all';
		} catch (e) {
			results = out;
			toast.error(errorMessage(e));
		} finally {
			busy = null;
		}
	}

	type Kind = 'created' | 'updated' | 'unchanged' | 'skipped' | 'error';
	const KIND: Record<string, Kind> = {
		create: 'created',
		update: 'updated',
		unchanged: 'unchanged',
		skip: 'skipped',
		skipped: 'skipped',
		created: 'created',
		updated: 'updated',
		error: 'error'
	};
	function counts(list: { action: string }[]) {
		const c: Record<Kind, number> = { created: 0, updated: 0, unchanged: 0, skipped: 0, error: 0 };
		for (const r of list) c[KIND[r.action]]++;
		return c;
	}
	const shownRows = $derived<{ line: number; name: string; action: string; detail: string }[]>(
		(results ?? preview ?? []).map((r) => ({
			line: r.line,
			name: r.name,
			action: r.action,
			detail:
				'message' in r && r.message
					? r.message
					: 'fields' in r && r.fields
						? r.fields.join(', ')
						: ''
		}))
	);
	const tally = $derived(counts(shownRows));
	let filter = $state<Kind | 'all'>('all');
	const filtered = $derived(
		shownRows.filter((r) => filter === 'all' || KIND[r.action] === filter).slice(0, 500)
	);
	const writes = $derived(tally.created + tally.updated);
	const outcomes = $derived(new Map((results ?? []).map((o) => [o.line, o])));

	const LABEL: Record<
		Kind,
		{
			preview: string;
			result: string;
			variant: 'default' | 'secondary' | 'outline' | 'destructive';
		}
	> = {
		created: { preview: 'New', result: 'Added', variant: 'default' },
		updated: { preview: 'Update', result: 'Updated', variant: 'secondary' },
		unchanged: { preview: 'No change', result: 'No change', variant: 'outline' },
		skipped: { preview: 'Skip', result: 'Skipped', variant: 'outline' },
		error: { preview: 'Problem', result: 'Problem', variant: 'destructive' }
	};

	/** The rows that had problems, as a CSV to fix and import again. */
	function downloadProblems() {
		const problems = new Map(
			shownRows.filter((r) => r.action === 'error').map((r) => [r.line, r.detail])
		);
		const out = [
			[...header, 'Problem'],
			...rows
				.map((cells, k) => ({ cells, line: k + 2 }))
				.filter((r) => problems.has(r.line))
				.map((r) => [...r.cells, problems.get(r.line) ?? ''])
		];
		const url = URL.createObjectURL(
			new Blob(['﻿', toCsv(out)], { type: 'text/csv;charset=utf-8' })
		);
		const a = document.createElement('a');
		a.href = url;
		a.download = fileName.replace(/\.(csv|tsv|txt)$/i, '') + '-problems.csv';
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}
</script>

<PageHeader
	title={data ? `Import into ${data.displayName}` : 'Import'}
	crumbs={[
		{ label: 'CMS', href: `/s/${siteId}/cms` },
		{ label: data?.displayName ?? 'Collection', href: back }
	]}
/>
<div class="flex max-w-5xl flex-col gap-4 p-4 md:p-6">
	{#if collection.error}
		<p class="text-sm text-destructive">{errorMessage(collection.error)}</p>
	{:else if !data || !rights}
		<Skeleton class="h-40 w-full" />
	{:else if rights.writeMode === 'approval' || (!rights.create && !rights.edit)}
		<p class="text-sm text-muted-foreground">
			{rights.writeMode === 'approval'
				? 'Changes your role makes to this collection need approval, so it can’t import into it.'
				: 'Your role can’t add or edit items in this collection.'}
		</p>
	{:else}
		<Card.Root>
			<Card.Header>
				<Card.Title>File</Card.Title>
				<Card.Description>
					A CSV file from Webflow, Excel, Numbers or Google Sheets, with column names in the first
					row. Export the collection first for a file with the right columns.
				</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-2">
				<Field.Field>
					<Field.Label for="import-file">CSV file</Field.Label>
					<Input
						id="import-file"
						type="file"
						accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
						disabled={!!busy}
						onchange={pick}
					/>
				</Field.Field>
				{#if fileName}
					<p class="text-xs text-muted-foreground">
						{fileName} · {rows.length.toLocaleString()}
						{rows.length === 1 ? 'row' : 'rows'} · {header.length} columns
					</p>
				{/if}
			</Card.Content>
		</Card.Root>

		{#if fileName}
			<Card.Root>
				<Card.Header>
					<Card.Title>Columns</Card.Title>
					<Card.Description>
						Choose the field each column goes into. Columns left out aren’t imported, and fields
						without a column keep their values.
					</Card.Description>
				</Card.Header>
				<Card.Content>
					<Table.Root>
						<Table.Header>
							<Table.Row>
								<Table.Head>Column</Table.Head>
								<Table.Head class="hidden md:table-cell">Example</Table.Head>
								<Table.Head class="w-64">Import into</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each header as name, i (i)}
								<Table.Row>
									<Table.Cell class="font-medium">{name || `Column ${i + 1}`}</Table.Cell>
									<Table.Cell
										class="hidden max-w-72 truncate text-xs text-muted-foreground md:table-cell"
									>
										{sample(i)}
									</Table.Cell>
									<Table.Cell>
										<NativeSelect.Root
											class="h-8 w-full text-xs"
											aria-label={`Import ${name || `column ${i + 1}`} into`}
											value={columns[i] ?? ''}
											disabled={!!busy}
											onchange={(e: Event) =>
												setColumn(i, (e.currentTarget as HTMLSelectElement).value)}
										>
											<NativeSelect.Option value="">Don’t import</NativeSelect.Option>
											<NativeSelect.Option value={ID}>Item ID (to match items)</NativeSelect.Option>
											{#each targets as f (f.slug)}
												<NativeSelect.Option value={f.slug}>
													{f.displayName} · {fieldType(f).label}
												</NativeSelect.Option>
											{/each}
										</NativeSelect.Root>
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Options</Card.Title>
				</Card.Header>
				<Card.Content>
					<Field.Group>
						<Field.Set>
							<Field.Legend variant="label">Rows</Field.Legend>
							<Field.Description>
								A row matches an item with the same Item ID, or else the same slug.
							</Field.Description>
							<RadioGroup.Root bind:value={mode} disabled={!!busy}>
								{#each [['upsert', 'Add new items and update matching ones'], ['create', 'Only add new items'], ['update', 'Only update existing items']] as [value, label] (value)}
									<Field.Field orientation="horizontal">
										<RadioGroup.Item
											{value}
											id="mode-{value}"
											disabled={(value !== 'update' && !rights.create) ||
												(value !== 'create' && !rights.edit)}
										/>
										<Field.Label for="mode-{value}" class="font-normal">{label}</Field.Label>
									</Field.Field>
								{/each}
							</RadioGroup.Root>
						</Field.Set>
						<Field.Set>
							<Field.Legend variant="label">Empty cells</Field.Legend>
							<RadioGroup.Root bind:value={blanks} disabled={!!busy}>
								<Field.Field orientation="horizontal">
									<RadioGroup.Item value="keep" id="blanks-keep" />
									<Field.Label for="blanks-keep" class="font-normal">
										Leave the field as it is
									</Field.Label>
								</Field.Field>
								<Field.Field orientation="horizontal">
									<RadioGroup.Item value="clear" id="blanks-clear" />
									<Field.Label for="blanks-clear" class="font-normal">Clear the field</Field.Label>
								</Field.Field>
							</RadioGroup.Root>
						</Field.Set>
						<Field.Set>
							<Field.Legend variant="label">Save as</Field.Legend>
							{#if rights.writeMode === 'direct'}
								<RadioGroup.Root bind:value={saveAs} disabled={!!busy}>
									<Field.Field orientation="horizontal">
										<RadioGroup.Item value="draft" id="save-draft" />
										<Field.Label for="save-draft" class="font-normal">
											Drafts (published items keep their live version)
										</Field.Label>
									</Field.Field>
									<Field.Field orientation="horizontal">
										<RadioGroup.Item value="queue" id="save-queue" />
										<Field.Label for="save-queue" class="font-normal">
											Queued to go live with the next site publish
										</Field.Label>
									</Field.Field>
								</RadioGroup.Root>
							{:else}
								<Field.Description>Your role saves imported changes as drafts.</Field.Description>
							{/if}
						</Field.Set>
					</Field.Group>
				</Card.Content>
				<Card.Footer class="flex flex-wrap items-center gap-3">
					{#if !mapped.length}
						<p class="text-sm text-muted-foreground">Choose a field for at least one column.</p>
					{:else if !results}
						<Button variant={preview ? 'outline' : 'default'} disabled={!!busy} onclick={check}>
							{#if busy === 'preview'}<Spinner />{/if}
							{preview ? 'Check again' : `Check ${rows.length.toLocaleString()} rows`}
						</Button>
						{#if preview}
							<Button disabled={!!busy || !writes} onclick={run}>
								{#if busy === 'import'}<Spinner />{/if}
								Import {writes.toLocaleString()}
								{writes === 1 ? 'item' : 'items'}
							</Button>
						{/if}
					{:else}
						<Button variant="outline" href={back}>Back to {data.displayName}</Button>
					{/if}
					{#if busy}
						<Button variant="ghost" onclick={() => (stopped = true)}>Stop</Button>
					{/if}
					{#if mapped.length && !hasKey && mode !== 'create' && !preview}
						<p class="text-xs text-muted-foreground">
							No Item ID or slug column: rows match items by the slug made from their name.
						</p>
					{/if}
				</Card.Footer>
			</Card.Root>

			{#if busy}
				<div class="flex flex-col gap-1.5" role="status">
					<Progress value={done} max={rows.length} />
					<p class="text-xs text-muted-foreground">
						{busy === 'preview' ? 'Checked' : 'Imported'}
						{done.toLocaleString()} of {rows.length.toLocaleString()} rows…
					</p>
				</div>
			{/if}

			{#if preview || results}
				<Card.Root>
					<Card.Header>
						<Card.Title>{results ? 'Results' : 'Preview'}</Card.Title>
						<Card.Description>
							{results
								? 'What the import did.'
								: 'What importing would do. Nothing has been changed yet.'}
						</Card.Description>
						{#if tally.error && !busy}
							<Card.Action>
								<Button size="sm" variant="outline" onclick={downloadProblems}>
									<Icon name="DownloadIcon" />Rows with problems
								</Button>
							</Card.Action>
						{/if}
					</Card.Header>
					<Card.Content class="flex flex-col gap-3">
						<div class="flex flex-wrap gap-1" role="group" aria-label="Show rows">
							<Button
								size="sm"
								variant={filter === 'all' ? 'secondary' : 'ghost'}
								aria-pressed={filter === 'all'}
								onclick={() => (filter = 'all')}
							>
								All <span class="text-muted-foreground tabular-nums">{shownRows.length}</span>
							</Button>
							{#each Object.keys(LABEL) as Kind[] as kind (kind)}
								{#if tally[kind]}
									<Button
										size="sm"
										variant={filter === kind ? 'secondary' : 'ghost'}
										aria-pressed={filter === kind}
										onclick={() => (filter = kind)}
									>
										{results ? LABEL[kind].result : LABEL[kind].preview}
										<span class="text-muted-foreground tabular-nums">{tally[kind]}</span>
									</Button>
								{/if}
							{/each}
						</div>
						<Table.Root>
							<Table.Header>
								<Table.Row>
									<Table.Head class="w-16">Row</Table.Head>
									<Table.Head>Item</Table.Head>
									<Table.Head class="w-28"></Table.Head>
									<Table.Head class="hidden md:table-cell">Details</Table.Head>
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each filtered as r (r.line)}
									{@const kind = KIND[r.action]}
									{@const outcome = outcomes.get(r.line)}
									<Table.Row>
										<Table.Cell class="text-muted-foreground tabular-nums">{r.line}</Table.Cell>
										<Table.Cell class="max-w-64 truncate font-medium">
											{#if outcome?.itemId}
												<a
													class="hover:underline"
													href="/s/{siteId}/cms/{collectionId}/{outcome.itemId}"
												>
													{r.name}
												</a>
											{:else}
												{r.name}
											{/if}
											{#if r.detail}
												<span
													class={[
														'block text-xs font-normal whitespace-normal md:hidden',
														kind === 'error' ? 'text-destructive' : 'text-muted-foreground'
													]}
												>
													{r.detail}
												</span>
											{/if}
										</Table.Cell>
										<Table.Cell>
											<Badge variant={LABEL[kind].variant}>
												{results ? LABEL[kind].result : LABEL[kind].preview}
											</Badge>
										</Table.Cell>
										<Table.Cell
											class={[
												'hidden text-xs whitespace-normal md:table-cell',
												kind === 'error' ? 'text-destructive' : 'text-muted-foreground'
											]}
										>
											{r.detail}
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
						{#if filtered.length === 500}
							<p class="text-xs text-muted-foreground">Showing the first 500 rows.</p>
						{/if}
					</Card.Content>
				</Card.Root>
			{/if}
		{/if}
	{/if}
</div>
