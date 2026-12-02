<!--
	The site's 301 redirects: search, test an address, add one or a list, change, remove, export.
	Changes are made against what the person saw, so someone else's change in the meantime is shown
	rather than overwritten.
-->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { Held } from '#lib/held.svelte.js';
	import {
		followRedirect,
		fromProblem,
		parseRedirectList,
		redirectsCsv,
		tidyPath,
		toProblem,
		type Redirect
	} from '#lib/enterprise.js';
	import {
		addRedirect,
		editRedirect,
		importRedirects,
		redirects as redirectsQuery,
		removeRedirects
	} from '#lib/remote/seo-settings.remote.js';

	let {
		siteId,
		canEdit,
		address,
		publishHref
	}: {
		siteId: string;
		canEdit: boolean;
		address: string | null;
		publishHref: string | null;
	} = $props();

	const listQ = $derived(redirectsQuery(siteId));
	const list = new Held(
		() => listQ,
		() => siteId
	);
	const all = $derived(list.data?.redirects ?? []);

	let search = $state('');
	let shown = $state(100);
	const filtered = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return q
			? all.filter((r) => r.fromUrl.toLowerCase().includes(q) || r.toUrl.toLowerCase().includes(q))
			: all;
	});
	/** Old addresses, to spot redirects that lead to another redirect. */
	const sources = $derived(
		Object.fromEntries(all.map((r) => [tidyPath(r.fromUrl).toLowerCase(), r])) as Record<
			string,
			Redirect | undefined
		>
	);
	const chainsTo = (r: Redirect) =>
		r.toUrl.startsWith('/') ? sources[tidyPath(r.toUrl).toLowerCase()] : undefined;

	// ------------------------------------------------------------------ test an address
	let probe = $state('');
	const probed = $derived.by(() => {
		const raw = probe.trim();
		if (!raw) return null;
		let path = raw;
		try {
			if (/^https?:\/\//.test(raw)) path = new URL(raw).pathname;
		} catch {
			// keep what was typed
		}
		if (!path.startsWith('/')) path = `/${path}`;
		const hops: string[] = [];
		let at = path;
		for (let i = 0; i < 10; i++) {
			const next = followRedirect(at, all);
			if (!next) break;
			hops.push(next.to);
			if (!next.to.startsWith('/') || hops.slice(0, -1).includes(next.to)) break;
			at = next.to;
		}
		return { path, hops };
	});

	// ------------------------------------------------------------------ selection
	let selected = $state<string[]>([]);
	const selectedRows = $derived(all.filter((r) => selected.includes(r.id)));
	const allShownSelected = $derived(
		filtered.length > 0 && filtered.slice(0, shown).every((r) => selected.includes(r.id))
	);
	function toggle(id: string, on: boolean) {
		selected = on ? [...selected, id] : selected.filter((x) => x !== id);
	}
	function toggleAll(on: boolean) {
		const ids = filtered.slice(0, shown).map((r) => r.id);
		selected = on
			? [...selected, ...ids.filter((id) => !selected.includes(id))]
			: selected.filter((x) => !ids.includes(x));
	}
	$effect(() => {
		// Forget selections of redirects that are gone.
		const ids = all.map((r) => r.id);
		if (selected.some((id) => !ids.includes(id)))
			selected = selected.filter((id) => ids.includes(id));
	});

	// ------------------------------------------------------------------ add or change one
	let editing = $state<Redirect | 'new' | null>(null);
	let from = $state('');
	let to = $state('');
	let formError = $state('');
	let formBusy = $state(false);
	let conflict = $state<Redirect | null>(null);
	let touched = $state(false);
	const fromIssue = $derived(touched ? fromProblem(tidyPath(from)) : null);
	const toIssue = $derived(touched ? toProblem(to.trim()) : null);

	function openForm(r: Redirect | 'new', prefillFrom = '') {
		editing = r;
		from = r === 'new' ? prefillFrom : r.fromUrl;
		to = r === 'new' ? '' : r.toUrl;
		formError = '';
		conflict = null;
		touched = false;
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		void save();
	}

	async function save(force = false) {
		touched = true;
		if (fromProblem(tidyPath(from)) || toProblem(to.trim()) || !editing) return;
		formBusy = true;
		formError = '';
		try {
			if (editing === 'new') {
				await addRedirect({ siteId, fromUrl: from, toUrl: to });
				toast.success('Redirect added.');
				editing = null;
				return;
			}
			const res = await editRedirect({
				siteId,
				id: editing.id,
				fromUrl: from,
				toUrl: to,
				base: { fromUrl: editing.fromUrl, toUrl: editing.toUrl },
				force
			});
			if (res.gone) {
				toast.error('Someone removed this redirect in the meantime.');
				editing = null;
				void listQ.refresh();
			} else if (res.conflict) conflict = res.conflict;
			else {
				toast.success('Redirect saved.');
				editing = null;
			}
		} catch (e) {
			formError = errorMessage(e);
		} finally {
			formBusy = false;
		}
	}

	function useTheirs() {
		if (!conflict) return;
		editing = conflict;
		from = conflict.fromUrl;
		to = conflict.toUrl;
		conflict = null;
	}

	// ------------------------------------------------------------------ remove
	let removing = $state(false);
	async function remove(rows: Redirect[]) {
		if (!rows.length) return;
		const what =
			rows.length === 1 ? `the redirect from ${rows[0].fromUrl}` : `${rows.length} redirects`;
		if (
			!confirm(
				`Remove ${what}? Visitors to the old address will see a missing page once the site is published.`
			)
		)
			return;
		removing = true;
		try {
			const res = await removeRedirects({
				siteId,
				redirects: rows.map(({ id, fromUrl, toUrl }) => ({ id, fromUrl, toUrl }))
			});
			selected = selected.filter((id) => !rows.some((r) => r.id === id));
			if (res.changedMeanwhile.length) {
				toast.warning(
					`Removed ${res.removed}. Left ${res.changedMeanwhile.length} someone changed in the meantime: ${res.changedMeanwhile.slice(0, 3).join(', ')}.`
				);
			} else
				toast.success(
					res.removed === 1 ? 'Redirect removed.' : `Removed ${res.removed} redirects.`
				);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			removing = false;
		}
	}

	// ------------------------------------------------------------------ add a list
	let importing = $state(false);
	let importText = $state('');
	let importBusy = $state(false);
	let importResult = $state<Awaited<ReturnType<typeof importRedirects>> | null>(null);
	const importPreview = $derived(parseRedirectList(importText));
	const LIST_EXAMPLE = [
		'/old-page /new-page',
		'/2019/launch /blog/launch',
		'/shop/(.*) https://shop.example.com/%1'
	].join('\n');

	async function runImport(event: SubmitEvent) {
		event.preventDefault();
		importBusy = true;
		try {
			importResult = await importRedirects({ siteId, text: importText });
			if (importResult.added) toast.success(`Added ${importResult.added} redirects.`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			importBusy = false;
		}
	}

	function download() {
		const blob = new Blob([redirectsCsv(all)], { type: 'text/csv' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = 'redirects.csv';
		a.click();
		URL.revokeObjectURL(a.href);
	}

	const external = (url: string) => /^https?:\/\//.test(url);
	const href = (url: string) => (external(url) ? url : address ? `${address}${url}` : null);
</script>

{#snippet target(r: Redirect, next: Redirect | undefined)}
	{#if href(r.toUrl)}
		<a
			class="underline-offset-2 hover:underline"
			href={href(r.toUrl)}
			target="_blank"
			rel="noopener noreferrer"
		>
			{r.toUrl}
		</a>
	{:else}
		{r.toUrl}
	{/if}
	{#if next}
		<Badge variant="outline" class="ms-1 font-sans" title="Then redirects to {next.toUrl}">
			Redirects again
		</Badge>
	{/if}
{/snippet}

<Card.Root>
	<Card.Header>
		<Card.Title>301 redirects</Card.Title>
		<Card.Description>
			Send visitors and search engines from old addresses to new ones. A pattern like
			<code class="font-mono text-xs">/blog/(.*)</code> with
			<code class="font-mono text-xs">/news/%1</code> moves a whole section.
		</Card.Description>
		{#if canEdit}
			<Card.Action class="flex flex-wrap justify-end gap-2">
				<Button
					size="sm"
					variant="outline"
					onclick={() => ((importing = true), (importResult = null))}
				>
					<Icon name="ListIcon" />Add a list
				</Button>
				<Button size="sm" onclick={() => openForm('new')}>
					<Icon name="PlusIcon" />Add redirect
				</Button>
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="grid gap-4">
		{#if list.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(list.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void listQ.refresh()}>Try again</Button>
			</div>
		{:else if !list.data}
			<Skeleton class="h-64 w-full" />
		{:else}
			<div class="grid gap-3 sm:grid-cols-2">
				<Field.Field>
					<Field.Label for="redirect-search">Search</Field.Label>
					<Input
						id="redirect-search"
						type="search"
						placeholder="An old or new address"
						bind:value={search}
						oninput={() => (shown = 100)}
					/>
				</Field.Field>
				<Field.Field>
					<Field.Label for="redirect-test">Test an address</Field.Label>
					<Input id="redirect-test" placeholder="/old-page" bind:value={probe} />
				</Field.Field>
			</div>
			{#if probed}
				<p class="text-sm" role="status">
					{#if probed.hops.length}
						<code class="font-mono text-xs">{probed.path}</code>
						{#each probed.hops as hop, i (i)}
							→ <code class="font-mono text-xs">{hop}</code>
						{/each}
						{#if probed.hops.length > 1}
							<span class="text-amber-700 dark:text-amber-400">
								· {probed.hops.length} redirects in a row; point the first straight at the last.
							</span>
						{/if}
					{:else}
						No redirect for <code class="font-mono text-xs">{probed.path}</code>.
						{#if canEdit}
							<button
								type="button"
								class="underline underline-offset-2"
								onclick={() => openForm('new', probed.path)}
							>
								Add one
							</button>
						{/if}
					{/if}
				</p>
			{/if}

			<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
				<span class="me-auto">
					{#if search.trim()}
						{filtered.length} of {all.length} redirects
					{:else}
						{all.length} {all.length === 1 ? 'redirect' : 'redirects'}
					{/if}
				</span>
				{#if canEdit && selected.length}
					<Button
						size="sm"
						variant="outline"
						disabled={removing}
						onclick={() => void remove(selectedRows)}
					>
						{#if removing}<Spinner />{:else}<Icon name="Trash2Icon" />{/if}
						Remove {selected.length}
					</Button>
				{/if}
				{#if all.length}
					<Button size="sm" variant="ghost" onclick={download}>
						<Icon name="DownloadIcon" />Export CSV
					</Button>
				{/if}
			</div>

			{#if filtered.length}
				<div
					class="overflow-x-auto rounded-lg border transition-opacity"
					class:opacity-60={list.stale}
				>
					<Table.Root>
						<Table.Header>
							<Table.Row>
								{#if canEdit}
									<Table.Head class="w-8">
										<Checkbox
											aria-label="Select all shown"
											checked={allShownSelected}
											onCheckedChange={(on) => toggleAll(on === true)}
										/>
									</Table.Head>
								{/if}
								<Table.Head>
									<span class="sm:hidden">Redirect</span>
									<span class="hidden sm:inline">Old address</span>
								</Table.Head>
								<Table.Head class="hidden sm:table-cell">New address</Table.Head>
								{#if canEdit}<Table.Head class="w-20">
										<span class="sr-only">Actions</span>
									</Table.Head>{/if}
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each filtered.slice(0, shown) as r (r.id)}
								{@const next = chainsTo(r)}
								<Table.Row>
									{#if canEdit}
										<Table.Cell>
											<Checkbox
												aria-label="Select the redirect from {r.fromUrl}"
												checked={selected.includes(r.id)}
												onCheckedChange={(on) => toggle(r.id, on === true)}
											/>
										</Table.Cell>
									{/if}
									<Table.Cell class="max-w-64 font-mono text-xs break-all">
										{r.fromUrl}
										<!-- On a phone the new address goes under the old one. -->
										<div class="mt-1 text-muted-foreground sm:hidden">
											→ {@render target(r, next)}
										</div>
									</Table.Cell>
									<Table.Cell class="hidden max-w-72 font-mono text-xs break-all sm:table-cell">
										{@render target(r, next)}
									</Table.Cell>
									{#if canEdit}
										<Table.Cell class="text-end whitespace-nowrap">
											<Button
												size="icon-sm"
												variant="ghost"
												aria-label="Change the redirect from {r.fromUrl}"
												onclick={() => openForm(r)}
											>
												<Icon name="PencilIcon" />
											</Button>
											<Button
												size="icon-sm"
												variant="ghost"
												aria-label="Remove the redirect from {r.fromUrl}"
												disabled={removing}
												onclick={() => void remove([r])}
											>
												<Icon name="Trash2Icon" />
											</Button>
										</Table.Cell>
									{/if}
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</div>
				{#if filtered.length > shown}
					<Button
						size="sm"
						variant="outline"
						class="justify-self-start"
						onclick={() => (shown += 200)}
					>
						Show more ({filtered.length - shown} left)
					</Button>
				{/if}
			{:else if all.length}
				<p class="text-sm text-muted-foreground">No redirect matches “{search}”.</p>
			{:else}
				<p class="text-sm text-muted-foreground">This site has no redirects yet.</p>
			{/if}
			<p class="text-xs text-muted-foreground">
				Redirects take effect on the live site the next time it's published.
				{#if publishHref}<a class="underline underline-offset-2" href={publishHref}>Publish</a>{/if}
			</p>
		{/if}
	</Card.Content>
</Card.Root>

<Dialog.Root
	open={editing !== null}
	onOpenChange={(open: boolean) => {
		if (!open) editing = null;
	}}
>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{editing === 'new' ? 'Add redirect' : 'Change redirect'}</Dialog.Title>
			<Dialog.Description>
				The old address is a path on this site. The new one can be a path here or a full address
				elsewhere.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={submit} novalidate>
			<Field.Group>
				{#if conflict}
					<div
						class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5"
						role="alert"
					>
						<p class="text-sm">
							Someone changed this redirect while you were editing. It now goes from
							<code class="font-mono text-xs">{conflict.fromUrl}</code> to
							<code class="font-mono text-xs">{conflict.toUrl}</code>.
						</p>
						<div class="flex gap-2">
							<Button size="sm" variant="outline" type="button" onclick={useTheirs}>
								Use theirs
							</Button>
							<Button
								size="sm"
								variant="outline"
								type="button"
								disabled={formBusy}
								onclick={() => void save(true)}
							>
								Keep mine
							</Button>
						</div>
					</div>
				{/if}
				<Field.Field data-invalid={fromIssue ? true : undefined}>
					<Field.Label for="redirect-from">Old address</Field.Label>
					<Input
						id="redirect-from"
						bind:value={from}
						placeholder="/old-page"
						class="font-mono"
						autocomplete="off"
						aria-invalid={fromIssue ? true : undefined}
					/>
					{#if fromIssue}<Field.Error>{fromIssue}</Field.Error>{/if}
				</Field.Field>
				<Field.Field data-invalid={toIssue ? true : undefined}>
					<Field.Label for="redirect-to">New address</Field.Label>
					<Input
						id="redirect-to"
						bind:value={to}
						placeholder="/new-page"
						class="font-mono"
						autocomplete="off"
						aria-invalid={toIssue ? true : undefined}
					/>
					{#if toIssue}<Field.Error>{toIssue}</Field.Error>{/if}
				</Field.Field>
				{#if formError}<p class="text-sm text-destructive" role="alert">{formError}</p>{/if}
				<Dialog.Footer>
					<Button type="submit" disabled={formBusy || !from.trim() || !to.trim()}>
						{#if formBusy}<Spinner />{/if}
						{editing === 'new' ? 'Add redirect' : 'Save'}
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={importing}>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>Add a list of redirects</Dialog.Title>
			<Dialog.Description>
				One redirect per line: the old address, then the new one, separated by a space, comma or
				tab. A two-column CSV from a spreadsheet works too.
			</Dialog.Description>
		</Dialog.Header>
		{#if importResult}
			<div class="grid gap-2 text-sm" role="status">
				<p>
					Added {importResult.added}
					{importResult.added === 1 ? 'redirect' : 'redirects'}.
				</p>
				{#if importResult.failed}
					<p class="text-destructive">
						Webflow stopped accepting them: {importResult.failed}
						{importResult.notTried} weren't tried.
					</p>
				{/if}
				{#if importResult.skipped.length || importResult.problems.length}
					<p>Not added:</p>
					<ul class="max-h-48 list-disc overflow-auto ps-5 text-muted-foreground">
						{#each importResult.skipped as s (s.fromUrl)}
							<li><code class="font-mono text-xs">{s.fromUrl}</code>: {s.problem}</li>
						{/each}
						{#each importResult.problems as p (p.line)}
							<li>Line {p.line}: {p.problem}</li>
						{/each}
					</ul>
				{/if}
				<Dialog.Footer>
					<Button onclick={() => ((importing = false), (importText = ''), (importResult = null))}>
						Done
					</Button>
				</Dialog.Footer>
			</div>
		{:else}
			<form onsubmit={(e) => void runImport(e)}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="redirect-list">Redirects</Field.Label>
						<Textarea
							id="redirect-list"
							bind:value={importText}
							class="min-h-48 font-mono text-xs"
							placeholder={LIST_EXAMPLE}
						/>
						<Field.Description>
							{importPreview.redirects.length}
							{importPreview.redirects.length === 1 ? 'redirect' : 'redirects'} to add{#if importPreview.problems.length},
								{importPreview.problems.length}
								{importPreview.problems.length === 1 ? 'line' : 'lines'} with a problem{/if}. At
							most 200 at a time.
						</Field.Description>
					</Field.Field>
					{#if importPreview.problems.length}
						<ul class="max-h-32 list-disc overflow-auto ps-5 text-sm text-destructive">
							{#each importPreview.problems.slice(0, 20) as p (p.line)}
								<li>Line {p.line}: {p.problem}</li>
							{/each}
						</ul>
					{/if}
					<Dialog.Footer>
						<Button
							type="submit"
							disabled={importBusy ||
								!importPreview.redirects.length ||
								importPreview.redirects.length > 200}
						>
							{#if importBusy}<Spinner />{/if}
							Add {importPreview.redirects.length || ''}
							{importPreview.redirects.length === 1 ? 'redirect' : 'redirects'}
						</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
