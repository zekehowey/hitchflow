<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { SvelteSet } from 'svelte/reactivity';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import { eventValue } from '#lib/utils.js';
	import { formatBytes } from '#lib/review/upload.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		assetFolders,
		assetLibrary,
		createAssetFolder,
		deleteAssets,
		refreshAssets,
		updateAsset
	} from '#lib/remote/assets.remote.js';

	type Asset = NonNullable<typeof library.current>['assets'][number];
	type Kind = 'image' | 'video' | 'document' | 'other';
	type Sort = 'newest' | 'oldest' | 'name' | 'size';
	const PAGE = 60;

	const siteId = $derived(page.params.siteId!);
	const params = $derived(page.url.searchParams);
	const folder = $derived(params.get('folder') ?? undefined);
	const kind = $derived((params.get('kind') as Kind | null) ?? undefined);
	const sort = $derived((params.get('sort') as Sort | null) ?? 'newest');
	const q = $derived(params.get('q') ?? '');
	const offset = $derived(Math.max(0, Number(params.get('page') ?? 1) - 1) * PAGE);
	let search = $state(page.url.searchParams.get('q') ?? '');
	let view = $state<'grid' | 'list'>('grid');

	const library = $derived(assetLibrary({ siteId, folder, q: q || undefined, kind, sort, offset }));
	const folders = $derived(assetFolders(siteId));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.assets(siteId)],
		() => Promise.all([library.refresh(), folders.refresh()])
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

	const folderName = $derived(
		folder === 'none'
			? 'Not in a folder'
			: folder
				? (folders.current?.folders.find((f) => f.id === folder)?.name ?? 'Folder')
				: 'All assets'
	);
	const isImage = (a: Asset) => (a.contentType ?? '').startsWith('image/');
	const isVideo = (a: Asset) => (a.contentType ?? '').startsWith('video/');

	// ---- uploads (drag and drop or the button), into the folder in view
	let fileInput = $state<HTMLInputElement | null>(null);
	let dragging = $state(false);
	let uploads = $state<
		{ name: string; state: 'waiting' | 'uploading' | 'done' | 'failed'; error?: string }[]
	>([]);
	async function upload(files: FileList | File[] | null) {
		if (!files?.length) return;
		const list = [...files];
		uploads = list.map((f) => ({ name: f.name, state: 'waiting' }));
		for (const [i, file] of list.entries()) {
			uploads[i].state = 'uploading';
			const form = new FormData();
			form.set('siteId', siteId);
			form.set('file', file);
			if (folder && folder !== 'none') form.set('folderId', folder);
			try {
				const response = await fetch('/api/assets', { method: 'POST', body: form });
				if (!response.ok) {
					const body = (await response.json().catch(() => ({}))) as { message?: string };
					throw new Error(body.message ?? 'Upload failed.');
				}
				uploads[i].state = 'done';
			} catch (e) {
				uploads[i] = { ...uploads[i], state: 'failed', error: errorMessage(e) };
			}
		}
		const failed = uploads.filter((u) => u.state === 'failed').length;
		if (failed) toast.error(`${failed} of ${list.length} uploads failed.`);
		else toast.success(`Uploaded ${list.length} ${list.length === 1 ? 'file' : 'files'}.`);
		await Promise.all([library.refresh(), folders.refresh()]);
		if (fileInput) fileInput.value = '';
		setTimeout(() => (uploads = uploads.filter((u) => u.state === 'failed')), 2500);
	}

	// ---- selection and the details dialog
	const selected = new SvelteSet<string>();
	let detail = $state<Asset | null>(null);
	let name = $state('');
	let alt = $state('');
	let busy = $state(false);
	function open(a: Asset) {
		detail = a;
		name = a.name;
		alt = a.alt ?? '';
	}
	async function saveDetail(event: SubmitEvent) {
		event.preventDefault();
		if (!detail) return;
		busy = true;
		try {
			await updateAsset({
				siteId,
				assetId: detail.id,
				...(name !== detail.name ? { name } : {}),
				...(alt !== (detail.alt ?? '') ? { alt } : {})
			});
			await library.refresh();
			toast.success('Saved to Webflow.');
			detail = null;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
	async function remove(ids: string[]) {
		const label = ids.length === 1 ? 'this file' : `${ids.length} files`;
		if (!confirm(`Delete ${label} from Webflow? Pages that use them will show broken images.`))
			return;
		try {
			const result = await deleteAssets({ siteId, assetIds: ids });
			for (const id of ids) selected.delete(id);
			detail = null;
			await Promise.all([library.refresh(), folders.refresh()]);
			if (result.failed) toast.error(`${result.failed} could not be deleted.`);
			else toast.success(`Deleted ${result.deleted}.`);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	let folderOpen = $state(false);
	let folderName2 = $state('');
	async function newFolder(event: SubmitEvent) {
		event.preventDefault();
		try {
			const { id } = await createAssetFolder({ siteId, name: folderName2 });
			folderOpen = false;
			folderName2 = '';
			await folders.refresh();
			setParam('folder', id);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	let refreshing = $state(false);
	async function refresh() {
		refreshing = true;
		try {
			await refreshAssets(siteId);
			await Promise.all([library.refresh(), folders.refresh()]);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			refreshing = false;
		}
	}
	const copy = (text: string) =>
		void navigator.clipboard.writeText(text).then(() => toast.success('Link copied'));
</script>

<PageHeader title="Assets" description="Images and files in this site's Webflow Assets.">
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
		<Button size="sm" variant="outline" onclick={() => (folderOpen = true)}>
			<Icon name="PlusIcon" /><span class="hidden sm:inline">New folder</span>
		</Button>
		<Button size="sm" onclick={() => fileInput?.click()}>
			<Icon name="UploadIcon" />Upload
		</Button>
		<input
			bind:this={fileInput}
			type="file"
			multiple
			class="hidden"
			aria-label="Upload files"
			onchange={(e) => upload(e.currentTarget.files)}
		/>
	{/snippet}
</PageHeader>

<div class="grid gap-4 p-4 md:p-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
	<nav aria-label="Folders" class="flex flex-col gap-0.5 text-sm">
		{#snippet folderLink(
			id: string | undefined,
			label: string,
			count: number | undefined,
			icon: 'LayersIcon' | 'InboxIcon' | 'ArchiveIcon'
		)}
			<button
				type="button"
				class={[
					'flex items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted',
					folder === id && 'bg-muted font-medium'
				]}
				onclick={() => setParam('folder', id)}
				aria-current={folder === id ? 'page' : undefined}
			>
				<Icon name={icon} class="size-4 text-muted-foreground" />
				<span class="flex-1 truncate">{label}</span>
				{#if count !== undefined}<span class="text-xs text-muted-foreground">{count}</span>{/if}
			</button>
		{/snippet}
		{@render folderLink(undefined, 'All assets', folders.current?.total, 'LayersIcon')}
		{#each folders.current?.folders ?? [] as f (f.id)}
			{@render folderLink(f.id, f.name, f.count, 'ArchiveIcon')}
		{/each}
		{#if folders.current?.folders.length}
			{@render folderLink('none', 'Not in a folder', folders.current?.unfiled, 'InboxIcon')}
		{/if}
	</nav>

	<section
		class="relative flex min-w-0 flex-col gap-3"
		aria-label={folderName}
		ondragover={(e) => {
			if (e.dataTransfer?.types.includes('Files')) {
				e.preventDefault();
				dragging = true;
			}
		}}
		ondragleave={(e) => {
			if (e.currentTarget === e.target) dragging = false;
		}}
		ondrop={(e) => {
			e.preventDefault();
			dragging = false;
			void upload(e.dataTransfer?.files ?? null);
		}}
	>
		<div class="flex flex-wrap items-center gap-2">
			<form
				onsubmit={(e) => {
					e.preventDefault();
					setParam('q', search.trim() || undefined);
				}}
			>
				<Input
					class="h-8 w-56"
					placeholder="Search by name"
					aria-label="Search assets"
					bind:value={search}
				/>
			</form>
			<NativeSelect.Root
				class="h-8 w-auto"
				aria-label="Type"
				value={kind ?? ''}
				onchange={(e: Event) => setParam('kind', eventValue(e) || undefined)}
			>
				<NativeSelect.Option value="">All types</NativeSelect.Option>
				<NativeSelect.Option value="image">Images</NativeSelect.Option>
				<NativeSelect.Option value="video">Videos</NativeSelect.Option>
				<NativeSelect.Option value="document">Documents</NativeSelect.Option>
				<NativeSelect.Option value="other">Other</NativeSelect.Option>
			</NativeSelect.Root>
			<NativeSelect.Root
				class="h-8 w-auto"
				aria-label="Sort"
				value={sort}
				onchange={(e: Event) =>
					setParam('sort', eventValue(e) === 'newest' ? undefined : eventValue(e))}
			>
				<NativeSelect.Option value="newest">Newest</NativeSelect.Option>
				<NativeSelect.Option value="oldest">Oldest</NativeSelect.Option>
				<NativeSelect.Option value="name">Name</NativeSelect.Option>
				<NativeSelect.Option value="size">Largest</NativeSelect.Option>
			</NativeSelect.Root>
			<ToggleGroup.Root
				type="single"
				variant="outline"
				size="sm"
				value={view}
				onValueChange={(v: string) => {
					if (v) view = v as typeof view;
				}}
				aria-label="View"
			>
				<ToggleGroup.Item value="grid" aria-label="Grid">
					<Icon name="LayoutDashboardIcon" />
				</ToggleGroup.Item>
				<ToggleGroup.Item value="list" aria-label="List"><Icon name="ListIcon" /></ToggleGroup.Item>
			</ToggleGroup.Root>
			{#if library.current?.syncedAt}
				<span
					class="text-xs text-muted-foreground"
					title="Changes made in Webflow show up within 10 minutes, or right away with Refresh."
				>
					Updated {timeAgo(library.current.syncedAt)}
				</span>
			{/if}
			{#if selected.size && library.current?.canDelete}
				<Button
					size="sm"
					variant="destructive"
					class="ms-auto"
					onclick={() => remove([...selected])}
				>
					<Icon name="Trash2Icon" />Delete {selected.size}
				</Button>
			{/if}
		</div>

		{#if uploads.length}
			<ul class="flex flex-col gap-1 rounded-lg border p-2 text-xs" aria-label="Uploads">
				{#each uploads as u, i (i)}
					<li class="flex items-center gap-2">
						<Icon
							name={u.state === 'done'
								? 'CheckIcon'
								: u.state === 'failed'
									? 'XIcon'
									: 'Loader2Icon'}
							class={`size-3.5 ${u.state === 'uploading' ? 'animate-spin' : ''} ${u.state === 'failed' ? 'text-destructive' : ''}`}
						/>
						<span class="truncate">{u.name}</span>
						{#if u.error}<span class="text-destructive">{u.error}</span>{/if}
					</li>
				{/each}
			</ul>
		{/if}

		{#if library.error}
			<p class="text-sm text-destructive">{errorMessage(library.error)}</p>
		{:else if !library.current}
			<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
				{#each Array(10) as _, i (i)}<Skeleton class="aspect-square w-full" />{/each}
			</div>
		{:else if !library.current.available}
			<Empty.Root class="border">
				<Empty.Header>
					<Empty.Media variant="icon"><Icon name="LockIcon" /></Empty.Media>
					<Empty.Title>Assets aren't available</Empty.Title>
					<Empty.Description>
						This site's Webflow token can't read assets. Reconnect it with assets:read and
						assets:write.
					</Empty.Description>
				</Empty.Header>
			</Empty.Root>
		{:else if library.current.assets.length === 0}
			<Empty.Root class="border">
				<Empty.Header>
					<Empty.Media variant="icon"><Icon name="ImageIcon" /></Empty.Media>
					<Empty.Title>{q || kind ? 'Nothing matches' : 'No files here yet'}</Empty.Title>
					<Empty.Description>Drop files here or use Upload.</Empty.Description>
				</Empty.Header>
			</Empty.Root>
		{:else if view === 'grid'}
			<ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5" aria-label="Files">
				{#each library.current.assets as a (a.id)}
					<li
						class={[
							'group relative overflow-hidden rounded-lg border',
							selected.has(a.id) && 'ring-2 ring-primary'
						]}
					>
						<button type="button" class="block w-full text-start" onclick={() => open(a)}>
							<div class="grid aspect-square place-items-center bg-muted/50">
								{#if isImage(a)}
									<img
										src={a.url}
										alt={a.alt ?? ''}
										class="size-full object-cover"
										loading="lazy"
									/>
								{:else}
									<Icon
										name={isVideo(a) ? 'VideoIcon' : 'FileTextIcon'}
										class="size-8 text-muted-foreground"
									/>
								{/if}
							</div>
							<span class="block truncate px-2 pt-1.5 text-xs font-medium">{a.name}</span>
							<span class="block px-2 pb-1.5 text-xs text-muted-foreground">
								{a.size ? formatBytes(a.size) : ''}{isImage(a) && !a.alt ? ' · no alt text' : ''}
							</span>
						</button>
						<div
							class={[
								'absolute start-2 top-2',
								!selected.has(a.id) &&
									'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
							]}
						>
							<Checkbox
								class="bg-background"
								aria-label={`Select ${a.name}`}
								checked={selected.has(a.id)}
								onCheckedChange={(v) => (v ? selected.add(a.id) : selected.delete(a.id))}
							/>
						</div>
					</li>
				{/each}
			</ul>
		{:else}
			<ul class="flex flex-col divide-y rounded-lg border" aria-label="Files">
				{#each library.current.assets as a (a.id)}
					<li class="flex items-center gap-3 p-2">
						<Checkbox
							aria-label={`Select ${a.name}`}
							checked={selected.has(a.id)}
							onCheckedChange={(v) => (v ? selected.add(a.id) : selected.delete(a.id))}
						/>
						<button
							type="button"
							class="flex min-w-0 flex-1 items-center gap-3 text-start"
							onclick={() => open(a)}
						>
							<div
								class="grid size-10 shrink-0 place-items-center overflow-hidden rounded bg-muted/50"
							>
								{#if isImage(a)}
									<img src={a.url} alt="" class="size-full object-cover" loading="lazy" />
								{:else}
									<Icon
										name={isVideo(a) ? 'VideoIcon' : 'FileTextIcon'}
										class="size-4 text-muted-foreground"
									/>
								{/if}
							</div>
							<span class="min-w-0 flex-1 truncate text-sm">{a.name}</span>
							<span class="hidden text-xs text-muted-foreground sm:inline">{a.contentType}</span>
							<span class="w-16 text-end text-xs text-muted-foreground">
								{a.size ? formatBytes(a.size) : ''}
							</span>
							<span class="hidden w-24 text-end text-xs text-muted-foreground md:inline">
								{timeAgo(a.createdOn)}
							</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}

		{#if library.current?.available && library.current.total > PAGE}
			<div class="flex items-center justify-between text-sm text-muted-foreground">
				<span>
					{offset + 1}–{Math.min(offset + PAGE, library.current.total)} of {library.current.total}
				</span>
				<div class="flex gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={offset === 0}
						onclick={() => setParam('page', String(offset / PAGE))}
					>
						Previous
					</Button>
					<Button
						size="sm"
						variant="outline"
						disabled={offset + PAGE >= library.current.total}
						onclick={() => setParam('page', String(offset / PAGE + 2))}
					>
						Next
					</Button>
				</div>
			</div>
		{/if}

		{#if dragging}
			<div
				class="pointer-events-none absolute inset-0 grid place-items-center rounded-lg border-2 border-dashed border-primary bg-primary/5 text-sm font-medium text-primary"
			>
				Drop to upload to {folderName === 'All assets' || folder === 'none'
					? 'the site'
					: folderName}
			</div>
		{/if}
	</section>
</div>

<Dialog.Root open={!!detail} onOpenChange={(o) => !o && (detail = null)}>
	<Dialog.Content class="sm:max-w-xl">
		{#if detail}
			<Dialog.Header>
				<Dialog.Title class="truncate">{detail.name}</Dialog.Title>
				<Dialog.Description>
					{detail.contentType ?? 'File'}{detail.size ? ` · ${formatBytes(detail.size)}` : ''} · added
					{formatDateTime(detail.createdOn)}
				</Dialog.Description>
			</Dialog.Header>
			<div class="grid max-h-72 place-items-center overflow-hidden rounded-lg border bg-muted/40">
				{#if isImage(detail)}
					<img src={detail.url} alt={detail.alt ?? ''} class="max-h-72 object-contain" />
				{:else if isVideo(detail)}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video src={detail.url} controls class="max-h-72"></video>
				{:else}
					<Icon name="FileTextIcon" class="m-8 size-10 text-muted-foreground" />
				{/if}
			</div>
			<form onsubmit={saveDetail}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="asset-name">Name</Field.Label>
						<Input id="asset-name" bind:value={name} maxlength={100} required />
					</Field.Field>
					{#if isImage(detail)}
						<Field.Field>
							<Field.Label for="asset-alt">Alt text</Field.Label>
							<Textarea id="asset-alt" bind:value={alt} rows={2} maxlength={1000} />
							<Field.Description>
								Describes the image for screen readers and search engines.
							</Field.Description>
						</Field.Field>
					{/if}
					<Field.Field>
						<Field.Label for="asset-url">Link</Field.Label>
						<div class="flex gap-2">
							<Input id="asset-url" value={detail.url} readonly class="font-mono text-xs" />
							<Button type="button" size="sm" variant="outline" onclick={() => copy(detail!.url)}>
								<Icon name="CopyIcon" />Copy
							</Button>
						</div>
					</Field.Field>
					<Dialog.Footer class="gap-2">
						{#if library.current?.canDelete}
							<Button
								type="button"
								variant="ghost"
								class="me-auto text-destructive"
								onclick={() => remove([detail!.id])}
							>
								<Icon name="Trash2Icon" />Delete
							</Button>
						{/if}
						<Button
							type="submit"
							disabled={busy || (name === detail.name && alt === (detail.alt ?? ''))}
						>
							Save
						</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={folderOpen}>
	<Dialog.Content>
		<Dialog.Header><Dialog.Title>New folder</Dialog.Title></Dialog.Header>
		<form onsubmit={newFolder}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="folder-name">Name</Field.Label>
					<Input id="folder-name" bind:value={folderName2} maxlength={100} required />
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={!folderName2.trim()}>Create</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
