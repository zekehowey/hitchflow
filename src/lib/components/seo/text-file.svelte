<!--
	robots.txt or llms.txt: the file as text, saved against the version the person started from.
	A newer version saved meanwhile (here or in Webflow) is shown next to theirs to choose from.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import {
		draftLlmsTxt,
		llmsTxt,
		robotsTxt,
		saveLlmsTxt,
		saveRobotsTxt
	} from '#lib/remote/seo-settings.remote.js';

	let {
		siteId,
		kind,
		canEdit,
		address,
		publishHref
	}: {
		siteId: string;
		kind: 'robots' | 'llms';
		canEdit: boolean;
		/** The site's address, to open the published file. */
		address: string | null;
		/** Where to publish the site, for people who may. */
		publishHref: string | null;
	} = $props();

	const file = $derived(kind === 'robots' ? 'robots.txt' : 'llms.txt');
	const source = $derived(kind === 'robots' ? robotsTxt(siteId) : llmsTxt(siteId));
	const loaded = $derived(source.current);
	const mode = $derived(loaded && 'mode' in loaded ? loaded.mode : 'text');

	let text = $state('');
	/** The version the person started from (what Webflow had when they loaded or saved). */
	let base = $state<string | null>(null);
	/** A newer version that arrived while the person had unsaved changes. */
	let newer = $state<string | null>(null);
	/** What Webflow has now, when saving found someone else's change. */
	let conflict = $state<string | null>(null);
	let busy = $state(false);
	let drafting = $state(false);
	const dirty = $derived(base !== null && text !== base);
	const bytes = $derived(new TextEncoder().encode(text).length);
	const lines = $derived(text ? text.split('\n').length : 0);
	const size = $derived(
		bytes < 1024
			? `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`
			: `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
	);

	$effect(() => {
		const current = loaded?.text;
		if (current === undefined) return;
		untrack(() => {
			if (base === null || !dirty) {
				text = current;
				base = current;
				newer = null;
			} else if (current !== base) newer = current;
		});
	});

	async function save(force = false) {
		if (base === null) return;
		busy = true;
		try {
			const res =
				kind === 'robots'
					? await saveRobotsTxt({ siteId, text, base, force })
					: await saveLlmsTxt({ siteId, text, base, force });
			if (res.conflict !== undefined) {
				conflict = res.conflict;
				return;
			}
			text = res.saved;
			base = res.saved;
			newer = null;
			conflict = null;
			const dropped = (res as { dropped?: string[] }).dropped ?? [];
			if (dropped.length) {
				toast.warning(
					`Saved ${file}, without ${dropped.length === 1 ? 'one line' : `${dropped.length} lines`} Webflow can't keep.`,
					{
						description: dropped.slice(0, 5).join('\n')
					}
				);
			} else toast.success(`Saved ${file}.`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	function useTheirs(theirs: string) {
		text = theirs;
		base = theirs;
		newer = null;
		conflict = null;
	}

	async function draft() {
		if (
			text.trim() &&
			!confirm('Replace what is in the box with a draft made from the site’s pages?')
		)
			return;
		drafting = true;
		try {
			text = await draftLlmsTxt(siteId);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			drafting = false;
		}
	}
</script>

<svelte:window
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (dirty) e.preventDefault();
	}}
/>

<Card.Root>
	<Card.Header>
		<Card.Title>{file}</Card.Title>
		<Card.Description>
			{#if kind === 'robots'}
				Tells search engines and other crawlers which parts of the site they may read. When the site
				is published, Webflow adds a Sitemap line and blocks crawlers turned off under Traffic
				controls.
			{:else}
				A plain summary of the site for AI assistants: what it is and its most useful pages, in
				Markdown.
			{/if}
		</Card.Description>
		{#if address}
			<Card.Action>
				<Button
					size="sm"
					variant="outline"
					href="{address}/{file}"
					target="_blank"
					rel="noopener noreferrer"
				>
					<Icon name="ExternalLinkIcon" />Live file
				</Button>
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="grid gap-3">
		{#if source.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(source.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void source.refresh()}>Try again</Button>
			</div>
		{:else if base === null}
			<Skeleton class="h-72 w-full" />
		{:else}
			{#if mode === 'rules'}
				<p class="text-sm text-muted-foreground">
					Webflow keeps this site's robots.txt as rules for each crawler: User-agent, Allow,
					Disallow and Sitemap lines. Comments and other lines, like Crawl-delay, aren't kept.
				</p>
			{/if}
			{#if conflict !== null}
				<div
					class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3"
					role="alert"
				>
					<p class="text-sm">
						Someone saved a different {file} while you were editing. Theirs:
					</p>
					<pre
						class="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{conflict ||
							'(empty)'}</pre>
					<div class="flex flex-wrap gap-2">
						<Button size="sm" variant="outline" onclick={() => useTheirs(conflict ?? '')}>
							Use theirs
						</Button>
						<Button size="sm" variant="outline" disabled={busy} onclick={() => void save(true)}>
							Keep mine
						</Button>
					</div>
				</div>
			{:else if newer !== null}
				<div
					class="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5 text-sm"
					role="status"
				>
					<span>Someone saved a newer version while you were editing.</span>
					<Button size="sm" variant="outline" onclick={() => useTheirs(newer ?? '')}>
						Load theirs
					</Button>
				</div>
			{/if}
			<Textarea
				aria-label={file}
				bind:value={text}
				readonly={!canEdit}
				spellcheck={kind === 'llms'}
				class="min-h-72 font-mono text-xs leading-relaxed"
				placeholder={kind === 'robots'
					? 'User-agent: *\nDisallow: /private/'
					: '# Site name\n\n> What the site is about\n\n## Pages\n\n- [Pricing](/pricing): plans and prices'}
			/>
			<div class="flex flex-wrap items-center gap-2">
				<span class="me-auto text-xs text-muted-foreground tabular-nums">
					{lines}
					{lines === 1 ? 'line' : 'lines'} · {size}
				</span>
				{#if canEdit}
					{#if kind === 'llms'}
						<Button size="sm" variant="ghost" disabled={drafting} onclick={() => void draft()}>
							{#if drafting}<Spinner />{:else}<Icon name="SparklesIcon" />{/if}
							Draft from pages
						</Button>
					{/if}
					{#if dirty}
						<Button size="sm" variant="ghost" onclick={() => (text = base ?? '')}>Discard</Button>
					{/if}
					<Button size="sm" disabled={!dirty || busy} onclick={() => void save()}>
						{#if busy}<Spinner />{/if}
						Save
					</Button>
				{/if}
			</div>
			<p class="text-xs text-muted-foreground">
				Changes reach the live {file} the next time the site is published.
				{#if publishHref}<a class="underline underline-offset-2" href={publishHref}>Publish</a>{/if}
			</p>
		{/if}
	</Card.Content>
</Card.Root>
