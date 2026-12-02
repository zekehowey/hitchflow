<!--
	Adds a registered script to every page of the site or to one page, or changes one already there:
	its version, where in the page it goes, and its attributes. If someone changed that script in
	the same place while the dialog was open, it says what they did: keep theirs, or save this
	anyway.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { changeScripts, type RegisteredView } from '#lib/remote/custom-code.remote.js';
	import {
		compareVersions,
		LOCATION_LABEL,
		MAX_ATTRIBUTES,
		type AppliedScript,
		type ApplyTarget,
		type ScriptLocation
	} from '#lib/custom-code.js';

	let {
		siteId,
		target = $bindable(null),
		registered,
		pages,
		lists,
		onpublishnote
	}: {
		siteId: string;
		target: ApplyTarget | null;
		registered: RegisteredView[];
		pages: { id: string; title: string; path: string }[] | null;
		/** What's applied now, by page id ('' for the whole site). */
		lists: Record<string, AppliedScript[]>;
		onpublishnote: () => void;
	} = $props();

	let pageId = $state<string | null>(null);
	let scriptId = $state('');
	let version = $state('');
	let location = $state<ScriptLocation>('footer');
	let attrs = $state<{ name: string; value: string }[]>([]);
	let conflict = $state<{ current: AppliedScript | null } | null>(null);
	let saving = $state(false);

	const scripts = $derived(
		registered
			.filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i)
			.map((r) => ({ id: r.id, name: r.displayName }))
	);
	const versions = $derived(
		registered
			.filter((r) => r.id === scriptId)
			.map((r) => r.version)
			.sort((a, b) => compareVersions(b, a))
	);
	const nameOf = (id: string) => registered.find((r) => r.id === id)?.displayName ?? id;
	const existing = $derived(
		target?.editing ??
			(scriptId ? (lists[pageId ?? ''] ?? []).find((s) => s.id === scriptId) : null) ??
			null
	);
	const where = $derived(
		pageId === null ? 'every page' : (pages?.find((p) => p.id === pageId)?.title ?? 'this page')
	);

	let opened: ApplyTarget | null = null;
	$effect(() => {
		const t = target;
		if (t && t !== opened) {
			opened = t;
			untrack(() => reset(t));
		}
		if (!t) opened = null;
	});

	function reset(t: ApplyTarget) {
		conflict = null;
		pageId = t.choosePage ? null : t.pageId;
		const e = t.editing;
		scriptId = e?.id ?? t.scriptId ?? scripts[0]?.id ?? '';
		version = e?.version ?? newest(scriptId);
		location = e?.location ?? 'footer';
		attrs = e ? Object.entries(e.attributes).map(([name, value]) => ({ name, value })) : [];
	}

	function newest(id: string) {
		return (
			registered
				.filter((r) => r.id === id)
				.map((r) => r.version)
				.sort((a, b) => compareVersions(b, a))[0] ?? ''
		);
	}

	function pickScript(id: string) {
		scriptId = id;
		version = newest(id);
		conflict = null;
	}

	async function save(event?: SubmitEvent, keepMine = false) {
		event?.preventDefault();
		if (!target || !scriptId || !version) return;
		if (target.choosePage && !pageId) {
			toast.error('Choose a page.');
			return;
		}
		const entry: AppliedScript = {
			id: scriptId,
			version,
			location,
			attributes: Object.fromEntries(
				attrs.filter((a) => a.name.trim()).map((a) => [a.name.trim(), a.value])
			)
		};
		const expected = keepMine && conflict ? conflict.current : existing;
		saving = true;
		try {
			const res = await changeScripts({
				siteId,
				pageId,
				change: { kind: 'set', entry, expected }
			});
			if (res.status === 'conflict') {
				conflict = { current: res.current };
				return;
			}
			toast.success(`${nameOf(scriptId)} ${version} is set on ${where}.`);
			onpublishnote();
			target = null;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}

	const describe = (s: AppliedScript) =>
		`version ${s.version}, ${LOCATION_LABEL[s.location].toLowerCase()}${
			Object.keys(s.attributes).length ? `, with ${Object.keys(s.attributes).join(', ')}` : ''
		}`;
</script>

<Dialog.Root
	open={!!target}
	onOpenChange={(open) => {
		if (!open) target = null;
	}}
>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{target?.editing ? `Change ${nameOf(target.editing.id)}` : 'Add a script'}
			</Dialog.Title>
			<Dialog.Description>
				{target?.editing
					? `On ${where}.`
					: target?.choosePage
						? 'Choose the page and the script.'
						: 'It runs on every page of the published site.'}
			</Dialog.Description>
		</Dialog.Header>
		<form id="apply-script" onsubmit={(e) => save(e)} class="flex flex-col gap-4">
			{#if target?.choosePage}
				<Field.Field>
					<Field.Label for="apply-page">Page</Field.Label>
					<NativeSelect.Root
						id="apply-page"
						class="w-full"
						bind:value={() => pageId ?? '', (v) => ((pageId = v || null), (conflict = null))}
						required
					>
						<NativeSelect.Option value="">Choose a page</NativeSelect.Option>
						{#each pages ?? [] as p (p.id)}
							<NativeSelect.Option value={p.id}>{p.title} ({p.path})</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
			{/if}
			<div class="grid gap-4 sm:grid-cols-[1fr_auto]">
				<Field.Field>
					<Field.Label for="apply-script-id">Script</Field.Label>
					<NativeSelect.Root
						id="apply-script-id"
						class="w-full"
						disabled={!!target?.editing}
						bind:value={() => scriptId, pickScript}
					>
						{#each scripts as s (s.id)}
							<NativeSelect.Option value={s.id}>{s.name}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
				<Field.Field>
					<Field.Label for="apply-version">Version</Field.Label>
					<NativeSelect.Root id="apply-version" bind:value={version}>
						{#each versions as v (v)}
							<NativeSelect.Option value={v}>{v}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
			</div>
			{#if !target?.editing && existing}
				<p class="text-sm text-muted-foreground">
					It's already on {where} ({describe(existing)}). Saving changes it.
				</p>
			{/if}
			<Field.Set>
				<Field.Legend variant="label">Where in the page</Field.Legend>
				<RadioGroup.Root
					bind:value={() => location, (v) => (location = v)}
					class="flex flex-wrap gap-4"
				>
					<Field.Field orientation="horizontal">
						<RadioGroup.Item value="header" id="apply-head" />
						<Field.Label for="apply-head" class="font-normal">Head</Field.Label>
					</Field.Field>
					<Field.Field orientation="horizontal">
						<RadioGroup.Item value="footer" id="apply-footer" />
						<Field.Label for="apply-footer" class="font-normal">
							End of body (after the page loads)
						</Field.Label>
					</Field.Field>
				</RadioGroup.Root>
			</Field.Set>
			<Field.Set>
				<Field.Legend variant="label">Attributes</Field.Legend>
				<Field.Description>
					Added to the script tag, like <code>defer</code> or <code>data-key</code>.
				</Field.Description>
				{#each attrs as a, i (i)}
					<div class="flex items-center gap-2">
						<Input
							aria-label="Attribute name"
							placeholder="name"
							class="w-36 font-mono text-xs"
							spellcheck={false}
							bind:value={a.name}
						/>
						<Input
							aria-label="Value of {a.name || 'the attribute'}"
							placeholder="value (optional)"
							class="min-w-0 flex-1 font-mono text-xs"
							spellcheck={false}
							bind:value={a.value}
						/>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Remove {a.name || 'this attribute'}"
							onclick={() => (attrs = attrs.filter((_, j) => j !== i))}
						>
							<Icon name="XIcon" />
						</Button>
					</div>
				{/each}
				{#if attrs.length < MAX_ATTRIBUTES}
					<div>
						<Button
							variant="outline"
							size="sm"
							onclick={() => (attrs = [...attrs, { name: '', value: '' }])}
						>
							<Icon name="PlusIcon" />Add attribute
						</Button>
					</div>
				{/if}
			</Field.Set>
			{#if conflict}
				<Alert.Root variant="destructive">
					<Icon name="TriangleAlertIcon" />
					<Alert.Title>Someone changed this meanwhile</Alert.Title>
					<Alert.Description>
						{conflict.current
							? `${nameOf(scriptId)} on ${where} is now ${describe(conflict.current)}.`
							: `${nameOf(scriptId)} was removed from ${where}.`}
					</Alert.Description>
				</Alert.Root>
			{/if}
		</form>
		<Dialog.Footer>
			{#if conflict}
				<Button variant="outline" onclick={() => (target = null)}>Use theirs</Button>
				<Button disabled={saving} onclick={() => save(undefined, true)}>Keep mine</Button>
			{:else}
				<Button variant="ghost" onclick={() => (target = null)}>Cancel</Button>
				<Button type="submit" form="apply-script" disabled={saving || !scriptId || !version}>
					{target?.editing ? 'Save' : existing ? 'Change it' : 'Add script'}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
