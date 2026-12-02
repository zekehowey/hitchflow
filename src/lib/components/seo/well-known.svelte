<!--
	Files served under /.well-known/ (Enterprise): app links, security.txt and the like. Webflow
	can't list a site's files, so this shows the ones set here, and can remove others by name.
-->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Item from '#lib/components/ui/item/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo, clock } from '#lib/time.js';
	import {
		MAX_WELL_KNOWN_FILES,
		WELL_KNOWN_PRESETS,
		wellKnownDataProblem,
		wellKnownNameProblem,
		type WellKnownType
	} from '#lib/enterprise.js';
	import {
		removeWellKnownFile,
		saveWellKnownFile,
		wellKnownFiles
	} from '#lib/remote/seo-settings.remote.js';

	let { siteId, canEdit, address }: { siteId: string; canEdit: boolean; address: string | null } =
		$props();

	const filesQ = $derived(wellKnownFiles(siteId));
	const files = $derived(filesQ.current ?? null);

	type File = NonNullable<typeof files>[number];
	let editing = $state<File | 'new' | null>(null);
	let name = $state('');
	let type = $state<WellKnownType>('application/json');
	let data = $state('');
	let base = $state<number | null>(null);
	let touched = $state(false);
	let busy = $state(false);
	let formError = $state('');
	let conflict = $state<{ data: string; contentType: WellKnownType; updatedAt: number } | null>(
		null
	);
	const nameIssue = $derived(touched ? wellKnownNameProblem(name.trim()) : null);
	const dataIssue = $derived(touched ? wellKnownDataProblem(data, type) : null);

	function open(f: File | 'new', preset?: (typeof WELL_KNOWN_PRESETS)[number]) {
		editing = f;
		name = f === 'new' ? (preset?.name ?? '') : f.name;
		type = f === 'new' ? (preset?.type ?? 'application/json') : f.contentType;
		data = f === 'new' ? '' : f.data;
		base = f === 'new' ? null : f.updatedAt;
		touched = false;
		formError = '';
		conflict = null;
	}

	function pickName() {
		const preset = WELL_KNOWN_PRESETS.find((p) => p.name === name.trim());
		if (preset) type = preset.type;
		else if (/\.json$/i.test(name)) type = 'application/json';
		else if (/\.txt$/i.test(name)) type = 'text/plain';
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		void save();
	}

	async function save(force = false) {
		touched = true;
		if (wellKnownNameProblem(name.trim()) || wellKnownDataProblem(data, type)) return;
		busy = true;
		formError = '';
		try {
			const res = await saveWellKnownFile({
				siteId,
				name: name.trim(),
				contentType: type,
				data,
				base,
				force
			});
			if (res.conflict) {
				conflict = res.conflict;
				return;
			}
			toast.success(`Saved ${name.trim()}.`);
			editing = null;
		} catch (e) {
			formError = errorMessage(e);
		} finally {
			busy = false;
		}
	}

	function useTheirs() {
		if (!conflict) return;
		data = conflict.data;
		type = conflict.contentType;
		base = conflict.updatedAt;
		conflict = null;
	}

	let removing = $state<string | null>(null);
	async function remove(fileName: string) {
		if (!confirm(`Remove /.well-known/${fileName} from the site?`)) return;
		removing = fileName;
		try {
			await removeWellKnownFile({ siteId, name: fileName });
			toast.success(`Removed ${fileName}.`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			removing = null;
		}
	}

	let otherName = $state('');
	const otherIssue = $derived(otherName.trim() ? wellKnownNameProblem(otherName.trim()) : null);

	const size = (text: string) => {
		const b = new TextEncoder().encode(text).length;
		return b < 1024 ? `${b} bytes` : `${(b / 1024).toFixed(1)} KB`;
	};
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Well-known files</Card.Title>
		<Card.Description>
			Files at /.well-known/ that apps and services look for: iOS and Android app links, security
			contacts, domain verification. Up to {MAX_WELL_KNOWN_FILES} files, each under 100 KB.
		</Card.Description>
		{#if canEdit}
			<Card.Action>
				<Button size="sm" onclick={() => open('new')}><Icon name="PlusIcon" />Add file</Button>
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="grid gap-4">
		{#if filesQ.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(filesQ.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void filesQ.refresh()}>Try again</Button>
			</div>
		{:else if !files}
			<Skeleton class="h-32 w-full" />
		{:else}
			{#if files.length}
				<Item.Group class="rounded-lg border">
					{#each files as f, i (f.name)}
						{#if i}<Item.Separator />{/if}
						<Item.Root size="sm">
							<Item.Media variant="icon"><Icon name="FileCodeIcon" /></Item.Media>
							<Item.Content>
								<Item.Title class="font-mono text-sm">{f.name}</Item.Title>
								<Item.Description>
									{f.contentType === 'application/json' ? 'JSON' : 'Text'} · {size(f.data)} · saved
									{timeAgo(new Date(f.updatedAt).toISOString(), clock.now)}{f.by
										? ` by ${f.by}`
										: ''}
								</Item.Description>
							</Item.Content>
							<Item.Actions>
								{#if address}
									<Button
										size="icon-sm"
										variant="ghost"
										href="{address}/.well-known/{f.name}"
										target="_blank"
										rel="noopener noreferrer"
										aria-label="Open {f.name} on the live site"
									>
										<Icon name="ExternalLinkIcon" />
									</Button>
								{/if}
								<Button
									size="icon-sm"
									variant="ghost"
									aria-label="{canEdit ? 'Change' : 'View'} {f.name}"
									onclick={() => open(f)}
								>
									<Icon name={canEdit ? 'PencilIcon' : 'EyeIcon'} />
								</Button>
								{#if canEdit}
									<Button
										size="icon-sm"
										variant="ghost"
										aria-label="Remove {f.name}"
										disabled={removing === f.name}
										onclick={() => void remove(f.name)}
									>
										{#if removing === f.name}<Spinner />{:else}<Icon name="Trash2Icon" />{/if}
									</Button>
								{/if}
							</Item.Actions>
						</Item.Root>
					{/each}
				</Item.Group>
			{:else}
				<p class="text-sm text-muted-foreground">No well-known files have been set here yet.</p>
			{/if}
			{#if canEdit}
				{@const left = WELL_KNOWN_PRESETS.filter((p) => !files.some((f) => f.name === p.name))}
				{#if left.length}
					<div class="flex flex-wrap items-center gap-2 text-sm">
						<span class="text-muted-foreground">Common files:</span>
						{#each left as p (p.name)}
							<Button size="sm" variant="outline" title={p.what} onclick={() => open('new', p)}>
								{p.name}
							</Button>
						{/each}
					</div>
				{/if}
				<form
					class="grid gap-2 border-t pt-4 sm:grid-cols-[1fr_auto] sm:items-end"
					onsubmit={(e) => {
						e.preventDefault();
						if (!otherIssue && otherName.trim()) {
							void remove(otherName.trim()).then(() => (otherName = ''));
						}
					}}
				>
					<Field.Field data-invalid={otherIssue ? true : undefined}>
						<Field.Label for="well-known-other">Remove a file set elsewhere</Field.Label>
						<Input
							id="well-known-other"
							placeholder="file-name.txt"
							class="font-mono"
							bind:value={otherName}
							aria-invalid={otherIssue ? true : undefined}
						/>
						<Field.Description>
							Webflow can't list the files a site has, so ones added in Webflow or by another tool
							aren't shown above.
						</Field.Description>
						{#if otherIssue}<Field.Error>{otherIssue}</Field.Error>{/if}
					</Field.Field>
					<Button type="submit" variant="outline" disabled={!otherName.trim() || !!otherIssue}>
						Remove
					</Button>
				</form>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>

<Dialog.Root
	open={editing !== null}
	onOpenChange={(o: boolean) => {
		if (!o) editing = null;
	}}
>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>
				{editing === 'new' ? 'Add a well-known file' : `/.well-known/${name}`}
			</Dialog.Title>
			<Dialog.Description>
				Saving replaces the file of that name on the site. It's served from /.well-known/ on every
				domain of the site.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={submit} novalidate>
			<Field.Group>
				{#if conflict}
					<div
						class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5"
						role="alert"
					>
						<p class="text-sm">Someone saved this file while you were editing it.</p>
						<div class="flex gap-2">
							<Button size="sm" variant="outline" type="button" onclick={useTheirs}>
								Use theirs
							</Button>
							<Button
								size="sm"
								variant="outline"
								type="button"
								disabled={busy}
								onclick={() => void save(true)}
							>
								Keep mine
							</Button>
						</div>
					</div>
				{/if}
				<div class="grid gap-3 sm:grid-cols-[1fr_10rem]">
					<Field.Field data-invalid={nameIssue ? true : undefined}>
						<Field.Label for="well-known-name">File name</Field.Label>
						<Input
							id="well-known-name"
							bind:value={name}
							list="well-known-presets"
							class="font-mono"
							readonly={editing !== 'new'}
							autocomplete="off"
							onchange={pickName}
							aria-invalid={nameIssue ? true : undefined}
						/>
						<datalist id="well-known-presets">
							{#each WELL_KNOWN_PRESETS as p (p.name)}<option value={p.name}>
									{p.what}
								</option>{/each}
						</datalist>
						{#if nameIssue}<Field.Error>{nameIssue}</Field.Error>{/if}
					</Field.Field>
					<Field.Field>
						<Field.Label for="well-known-type">Served as</Field.Label>
						<NativeSelect.Root id="well-known-type" bind:value={type} disabled={!canEdit}>
							<NativeSelect.Option value="application/json">JSON</NativeSelect.Option>
							<NativeSelect.Option value="text/plain">Plain text</NativeSelect.Option>
						</NativeSelect.Root>
					</Field.Field>
				</div>
				<Field.Field data-invalid={dataIssue ? true : undefined}>
					<Field.Label for="well-known-data">Content</Field.Label>
					<Textarea
						id="well-known-data"
						bind:value={data}
						readonly={!canEdit}
						spellcheck={false}
						class="min-h-56 font-mono text-xs"
						aria-invalid={dataIssue ? true : undefined}
					/>
					{#if dataIssue}<Field.Error>{dataIssue}</Field.Error>{/if}
				</Field.Field>
				{#if formError}<p class="text-sm text-destructive" role="alert">{formError}</p>{/if}
				{#if canEdit}
					<Dialog.Footer>
						<Button type="submit" disabled={busy || !name.trim()}>
							{#if busy}<Spinner />{/if}
							Save file
						</Button>
					</Dialog.Footer>
				{/if}
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
