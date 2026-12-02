<!--
	Registers a script with the site: code pasted here (Webflow hosts it, up to 2000 characters) or
	a file at an address (pinned to its current contents with an integrity hash). A registered
	version can't change, so a change is a new version, which can replace the old one wherever it's
	used.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { errorMessage } from '#lib/errors.js';
	import { registerScript, type RegisteredView } from '#lib/remote/custom-code.remote.js';
	import {
		DISPLAY_NAME,
		idOf,
		INLINE_LIMIT,
		inlineSource,
		nextVersion,
		SEMVER
	} from '#lib/custom-code.js';

	let {
		siteId,
		start = $bindable(null),
		registered,
		placesOf,
		onregistered
	}: {
		siteId: string;
		/** `of`: a new version of this script; null for a new script. Null closes the dialog. */
		start: { of: RegisteredView | null } | null;
		registered: RegisteredView[];
		/** Where older versions of a script are applied now. */
		placesOf: (id: string) => number;
		onregistered: (script: { id: string; version: string; isNew: boolean }) => void;
	} = $props();

	let kind = $state<'inline' | 'hosted'>('inline');
	let displayName = $state('');
	let version = $state('1.0.0');
	let source = $state('');
	let url = $state('');
	let canCopy = $state(false);
	let replaceApplied = $state(true);
	let saving = $state(false);

	const of = $derived(start?.of ?? null);
	const code = $derived(inlineSource(source));
	const tooLong = $derived((code ?? source).length > INLINE_LIMIT);
	const taken = $derived(
		!of && !!displayName.trim() && registered.some((r) => r.id === idOf(displayName))
	);
	const places = $derived(of ? placesOf(of.id) : 0);

	let opened: object | null = null;
	$effect(() => {
		const s = start;
		if (s && s !== opened) {
			opened = s;
			untrack(() => {
				const base = s.of;
				kind = base?.kind ?? 'inline';
				displayName = base?.displayName ?? '';
				version = base
					? nextVersion(registered.filter((r) => r.id === base.id).map((r) => r.version))
					: '1.0.0';
				source = base?.source ?? '';
				url = base?.kind === 'hosted' ? (base.hostedLocation ?? '') : '';
				canCopy = base?.canCopy ?? false;
				replaceApplied = true;
			});
		}
		if (!s) opened = null;
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!DISPLAY_NAME.test(displayName.trim())) {
			toast.error('Names are 1 to 50 letters, digits and spaces.');
			return;
		}
		if (!SEMVER.test(version.trim())) {
			toast.error('Versions look like 1.0.0.');
			return;
		}
		// Read before the dialog closes: closing clears `of`.
		const isNew = !of;
		saving = true;
		try {
			const res = await registerScript({
				siteId,
				kind,
				displayName: displayName.trim(),
				version: version.trim(),
				...(kind === 'inline' ? { source } : { url }),
				canCopy,
				replaceApplied: !!of && replaceApplied && places > 0
			});
			toast.success(
				`Registered ${displayName.trim()} ${res.version}${
					res.places ? `, now used in ${res.places} place${res.places === 1 ? '' : 's'}` : ''
				}.`
			);
			start = null;
			onregistered({ id: res.id, version: res.version, isNew });
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}
</script>

<Dialog.Root
	open={!!start}
	onOpenChange={(open) => {
		if (!open) start = null;
	}}
>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>{of ? `New version of ${of.displayName}` : 'Register a script'}</Dialog.Title>
			<Dialog.Description>
				Registering makes it available to add to the site or its pages. A version can't be changed
				afterwards; register a new one instead.
			</Dialog.Description>
		</Dialog.Header>
		<form id="register-script" onsubmit={save} class="flex flex-col gap-4">
			<ToggleGroup.Root
				type="single"
				variant="outline"
				bind:value={() => kind, (v) => v && (kind = v)}
				aria-label="How the script is given"
				class="w-full sm:w-auto"
			>
				<ToggleGroup.Item value="inline" class="flex-1">Code</ToggleGroup.Item>
				<ToggleGroup.Item value="hosted" class="flex-1">File at an address</ToggleGroup.Item>
			</ToggleGroup.Root>
			<div class="grid gap-4 sm:grid-cols-[1fr_8rem]">
				<Field.Field data-invalid={taken || undefined}>
					<Field.Label for="script-name">Name</Field.Label>
					<Input
						id="script-name"
						autocomplete="off"
						maxlength={50}
						disabled={!!of}
						bind:value={displayName}
						required
					/>
					<Field.Description>
						{taken
							? 'A script with this name is registered already: make a new version of it instead.'
							: 'Letters, digits and spaces. Shown in the site’s custom code in Webflow.'}
					</Field.Description>
				</Field.Field>
				<Field.Field>
					<Field.Label for="script-version">Version</Field.Label>
					<Input id="script-version" autocomplete="off" bind:value={version} required />
				</Field.Field>
			</div>
			{#if kind === 'inline'}
				<Field.Field data-invalid={code === null || tooLong || undefined}>
					<Field.Label for="script-source">JavaScript</Field.Label>
					<Textarea
						id="script-source"
						class="min-h-48 font-mono text-xs"
						spellcheck={false}
						bind:value={source}
						required
					/>
					<Field.Description class="flex flex-wrap justify-between gap-2">
						<span>
							{code === null
								? 'Paste only JavaScript: no <script> tags inside it.'
								: 'Webflow hosts it. A surrounding <script> tag is removed.'}
						</span>
						<span class={tooLong ? 'text-destructive' : ''}>
							{(code ?? source).length} / {INLINE_LIMIT}
						</span>
					</Field.Description>
				</Field.Field>
			{:else}
				<Field.Field>
					<Field.Label for="script-url">Address of the file</Field.Label>
					<Input
						id="script-url"
						type="url"
						inputmode="url"
						placeholder="https://cdn.jsdelivr.net/npm/package@1.2.3/dist/script.js"
						spellcheck={false}
						bind:value={url}
						required
					/>
					<Field.Description>
						It's downloaded now to pin its contents: if the file later changes, browsers refuse to
						run it. Use an address with a fixed version.
					</Field.Description>
				</Field.Field>
			{/if}
			<Field.Field orientation="horizontal">
				<Checkbox id="script-copy" bind:checked={canCopy} />
				<Field.Label for="script-copy" class="font-normal">
					Keep it when the site is duplicated or transferred
				</Field.Label>
			</Field.Field>
			{#if of && places}
				<Field.Field orientation="horizontal">
					<Checkbox id="script-replace" bind:checked={replaceApplied} />
					<Field.Label for="script-replace" class="font-normal">
						Use this version wherever {of.displayName} is used now ({places} place{places === 1
							? ''
							: 's'})
					</Field.Label>
				</Field.Field>
			{/if}
		</form>
		<Dialog.Footer>
			<Button variant="ghost" onclick={() => (start = null)}>Cancel</Button>
			<Button
				type="submit"
				form="register-script"
				disabled={saving || taken || (kind === 'inline' && (code === null || tooLong))}
			>
				{saving ? (kind === 'hosted' ? 'Downloading…' : 'Registering…') : 'Register'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
