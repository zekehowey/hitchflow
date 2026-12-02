<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { SvelteSet } from 'svelte/reactivity';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import FormValue from '#lib/components/forms/form-value.svelte';
	import SubmissionFiles from '#lib/components/forms/submission-files.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import { csvCell, download } from '#lib/review/export.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		deleteSubmissions,
		exportSubmissions,
		listSubmissions,
		refreshSubmissions,
		updateHiddenFields
	} from '#lib/remote/forms.remote.js';

	const siteId = $derived(page.params.siteId!);
	const formId = $derived(page.params.formId!);
	const q = $derived(page.url.searchParams.get('q') ?? '');
	const offset = $derived(Math.max(0, Number(page.url.searchParams.get('page') ?? 1) - 1) * 50);
	let search = $state(page.url.searchParams.get('q') ?? '');
	const data = $derived(listSubmissions({ siteId, formId, q: q || undefined, offset }));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.forms(siteId)],
		() => data.refresh()
	);

	function setParam(key: string, value: string | undefined) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy
		const next = new URLSearchParams(page.url.search);
		if (value) next.set(key, value);
		else next.delete(key);
		if (key !== 'page') next.delete('page');
		const query = next.toString();
		void goto(`${page.url.pathname}${query ? `?${query}` : ''}`, { replace: true, reset: false });
	}

	type Row = NonNullable<typeof data.current>['rows'][number];
	const visible = $derived((data.current?.columns ?? []).filter((c) => !c.hidden).slice(0, 4));
	const text = (v: unknown) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

	const selected = new SvelteSet<string>();
	let open = $state<Row | null>(null);
	let hiddenValues = $state<Record<string, string>>({});
	let saving = $state(false);
	function show(row: Row) {
		open = row;
		hiddenValues = Object.fromEntries(
			(data.current?.columns ?? [])
				.filter((c) => c.hidden)
				.map((c) => [c.name, text(row.data[c.name])])
		);
	}
	async function saveHidden(event: SubmitEvent) {
		event.preventDefault();
		if (!open) return;
		const changed = Object.fromEntries(
			Object.entries(hiddenValues).filter(([k, v]) => v !== text(open!.data[k]))
		);
		if (!Object.keys(changed).length) return;
		saving = true;
		try {
			await updateHiddenFields({ siteId, submissionId: open.id, data: changed });
			await data.refresh();
			toast.success('Saved to Webflow.');
			open = null;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}
	async function remove(ids: string[]) {
		if (
			!confirm(
				`Delete ${ids.length === 1 ? 'this submission' : `${ids.length} submissions`} from Webflow? This can't be undone.`
			)
		)
			return;
		try {
			const r = await deleteSubmissions({ siteId, ids });
			for (const id of ids) selected.delete(id);
			open = null;
			await data.refresh();
			if (r.failed) toast.error(`${r.failed} could not be deleted.`);
			else toast.success(`Deleted ${r.deleted}.`);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	let exporting = $state(false);
	async function exportCsv() {
		exporting = true;
		try {
			const all = await exportSubmissions({ siteId, formId, q: q || undefined });
			const header = ['Submitted', ...all.columns.map((c) => c.name)];
			const lines = [
				header.map(csvCell).join(','),
				...all.rows.map((r) =>
					[r.submittedAt, ...all.columns.map((c) => text(r.data[c.name]))].map(csvCell).join(',')
				)
			];
			const slug = all.name.replace(/[^\w-]+/g, '-').toLowerCase();
			download(`${slug}-submissions.csv`, lines.join('\r\n') + '\r\n', 'text/csv');
			toast.success(
				`Exported ${all.rows.length} ${all.rows.length === 1 ? 'submission' : 'submissions'}.`
			);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			exporting = false;
		}
	}
	let refreshing = $state(false);
	async function refresh() {
		refreshing = true;
		try {
			await refreshSubmissions(siteId);
			await data.refresh();
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			refreshing = false;
		}
	}
</script>

<PageHeader
	title={data.current?.form.name ?? 'Form'}
	crumbs={[{ label: 'Forms', href: `/s/${siteId}/forms` }]}
>
	{#snippet actions()}
		<Button
			size="sm"
			variant="ghost"
			onclick={refresh}
			disabled={refreshing}
			aria-label="Refresh from Webflow"
		>
			<Icon name="RefreshCwIcon" class={refreshing ? 'animate-spin' : ''} />
		</Button>
		<Button
			size="sm"
			variant="outline"
			onclick={exportCsv}
			disabled={exporting || !data.current?.total}
		>
			<Icon name="DownloadIcon" />Export CSV
		</Button>
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-2">
		<form
			onsubmit={(e) => {
				e.preventDefault();
				setParam('q', search.trim() || undefined);
			}}
		>
			<Input
				class="h-8 w-64"
				placeholder="Search submissions"
				aria-label="Search submissions"
				bind:value={search}
			/>
		</form>
		{#if data.current}
			<span class="text-sm text-muted-foreground">
				{data.current.total}
				{data.current.total === 1 ? 'submission' : 'submissions'}
			</span>
		{/if}
		{#if selected.size && data.current?.canDelete}
			<Button size="sm" variant="destructive" class="ms-auto" onclick={() => remove([...selected])}>
				<Icon name="Trash2Icon" />Delete {selected.size}
			</Button>
		{/if}
	</div>

	{#if data.error}
		<p class="text-sm text-destructive">{errorMessage(data.error)}</p>
	{:else if !data.current}
		<Skeleton class="h-80 w-full" />
	{:else if data.current.rows.length === 0}
		<p class="rounded-lg border p-8 text-center text-sm text-muted-foreground">
			{q ? 'No submissions match.' : 'No submissions yet.'}
		</p>
	{:else}
		<div class="overflow-x-auto rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						{#if data.current.canDelete}<Table.Head class="w-8"></Table.Head>{/if}
						<Table.Head class="w-40">Submitted</Table.Head>
						{#each visible as c (c.name)}<Table.Head>{c.name}</Table.Head>{/each}
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each data.current.rows as row (row.id)}
						<Table.Row class="cursor-pointer" onclick={() => show(row)}>
							{#if data.current.canDelete}
								<Table.Cell onclick={(e: MouseEvent) => e.stopPropagation()}>
									<Checkbox
										aria-label="Select submission"
										checked={selected.has(row.id)}
										onCheckedChange={(v) => (v ? selected.add(row.id) : selected.delete(row.id))}
									/>
								</Table.Cell>
							{/if}
							<Table.Cell
								class="text-xs whitespace-nowrap text-muted-foreground"
								title={formatDateTime(row.submittedAt)}
							>
								{timeAgo(row.submittedAt)}
							</Table.Cell>
							{#each visible as c (c.name)}
								<Table.Cell class="max-w-64 truncate text-sm">
									<FormValue value={row.data[c.name]} compact />
								</Table.Cell>
							{/each}
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
		{#if data.current.total > data.current.pageSize}
			<div class="flex items-center justify-between text-sm text-muted-foreground">
				<span>
					{offset + 1}–{Math.min(offset + data.current.pageSize, data.current.total)} of {data
						.current.total}
				</span>
				<div class="flex gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={offset === 0}
						onclick={() => setParam('page', String(offset / 50))}
					>
						Previous
					</Button>
					<Button
						size="sm"
						variant="outline"
						disabled={offset + data.current.pageSize >= data.current.total}
						onclick={() => setParam('page', String(offset / 50 + 2))}
					>
						Next
					</Button>
				</div>
			</div>
		{/if}
	{/if}
</div>

<Dialog.Root open={!!open} onOpenChange={(o) => !o && (open = null)}>
	<Dialog.Content class="sm:max-w-lg">
		{#if open && data.current}
			<Dialog.Header>
				<Dialog.Title>Submission</Dialog.Title>
				<Dialog.Description>{formatDateTime(open.submittedAt)}</Dialog.Description>
			</Dialog.Header>
			<dl class="flex flex-col gap-3 text-sm">
				{#each data.current.columns.filter((c) => !c.hidden) as c (c.name)}
					<div>
						<dt class="text-xs text-muted-foreground">{c.name}</dt>
						<dd class="break-words whitespace-pre-wrap"><FormValue value={open.data[c.name]} /></dd>
					</div>
				{/each}
			</dl>
			<SubmissionFiles {siteId} values={Object.values(open.data)} />
			{#if Object.keys(hiddenValues).length}
				<form onsubmit={saveHidden} class="flex flex-col gap-3 border-t pt-3">
					<p class="flex items-center gap-2 text-xs text-muted-foreground">
						<Badge variant="outline" class="text-[0.6rem]">Hidden fields</Badge> Not shown to visitors;
						you can change these.
					</p>
					<Field.Group>
						{#each Object.keys(hiddenValues) as name (name)}
							<Field.Field>
								<Field.Label for={`hidden-${name}`}>{name}</Field.Label>
								<Input id={`hidden-${name}`} bind:value={hiddenValues[name]} />
							</Field.Field>
						{/each}
					</Field.Group>
					<Dialog.Footer class="gap-2">
						{#if data.current.canDelete}
							<Button
								type="button"
								variant="ghost"
								class="me-auto text-destructive"
								onclick={() => remove([open!.id])}
							>
								<Icon name="Trash2Icon" />Delete
							</Button>
						{/if}
						<Button type="submit" disabled={saving}>Save</Button>
					</Dialog.Footer>
				</form>
			{:else if data.current.canDelete}
				<Dialog.Footer>
					<Button variant="ghost" class="text-destructive" onclick={() => remove([open!.id])}>
						<Icon name="Trash2Icon" />Delete
					</Button>
				</Dialog.Footer>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
