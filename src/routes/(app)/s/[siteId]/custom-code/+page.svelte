<!--
	A site's custom code, through the optional Webflow app: scripts registered to the site, and
	which run on every page or on single pages. Changes go live with the next site publish. Webflow
	only shows an app the scripts it added itself, so code pasted into the site's settings in
	Webflow isn't here.
-->
<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import ApplyDialog from '#lib/components/custom-code/apply-dialog.svelte';
	import RegisterDialog from '#lib/components/custom-code/register-dialog.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { clock, timeAgo } from '#lib/time.js';
	import {
		changeScripts,
		checkHostedScript,
		customCodeOverview,
		customCodePages,
		customCodeScripts,
		type RegisteredView
	} from '#lib/remote/custom-code.remote.js';
	import {
		compareVersions,
		LOCATION_LABEL,
		type AppliedScript,
		type ApplyTarget
	} from '#lib/custom-code.js';

	const siteId = $derived(page.params.siteId!);
	const overviewQ = $derived(customCodeOverview(siteId));
	const o = $derived(overviewQ.current);
	const connected = $derived(!!o?.connected);
	const scriptsQ = $derived(connected ? customCodeScripts(siteId) : null);
	const data = $derived(scriptsQ?.current ?? null);
	const pagesQ = $derived(connected ? customCodePages(siteId) : null);
	const pages = $derived(pagesQ?.current ?? null);
	const canEdit = $derived(o?.access === 'edit');

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.customCode(siteId)],
		() => {
			void overviewQ.refresh();
			void scriptsQ?.refresh();
		}
	);

	const nameOf = (id: string) => data?.registered.find((r) => r.id === id)?.displayName ?? id;
	const pageOf = (id: string | null) => (id ? (pages?.find((p) => p.id === id) ?? null) : null);
	const whereOf = (pageId: string | null) =>
		pageId ? (pageOf(pageId)?.title ?? 'a page') : 'every page';
	const blocks = $derived(data ? [data.site, ...data.pages] : []);
	const lists = $derived(
		Object.fromEntries(blocks.map((b) => [b.pageId ?? '', b.scripts])) as Record<
			string,
			AppliedScript[]
		>
	);
	/** Registered scripts, one entry per script with its versions newest first. */
	const library = $derived.by(() => {
		const all = data?.registered ?? [];
		return all
			.filter((r, i) => all.findIndex((x) => x.id === r.id) === i)
			.map((r) => ({
				id: r.id,
				name: r.displayName,
				versions: all
					.filter((x) => x.id === r.id)
					.sort((a, b) => compareVersions(b.version, a.version))
			}));
	});
	const newestOf = (id: string) => library.find((l) => l.id === id)?.versions[0]?.version ?? null;
	/** Where a script is applied (any version), for "use the new version everywhere". */
	const placesOf = (id: string) => blocks.filter((b) => b.scripts.some((s) => s.id === id)).length;
	const usedIn = (id: string, version: string) =>
		blocks
			.filter((b) => b.scripts.some((s) => s.id === id && s.version === version))
			.map((b) => whereOf(b.pageId));

	let applyTarget = $state<ApplyTarget | null>(null);
	let registerStart = $state<{ of: RegisteredView | null } | null>(null);
	let changedHere = $state(false);
	let checks = $state<Record<string, string>>({});

	function add(pageId: string | null, choosePage: boolean, scriptId: string | null = null) {
		applyTarget = { pageId, choosePage, editing: null, scriptId };
	}

	async function remove(pageId: string | null, entry: AppliedScript) {
		const name = nameOf(entry.id);
		const where = whereOf(pageId);
		if (!confirm(`Remove ${name} from ${where}? It stays registered, to add again later.`)) return;
		try {
			let res = await changeScripts({
				siteId,
				pageId,
				change: { kind: 'remove', id: entry.id, expected: entry }
			});
			if (res.status === 'conflict') {
				const now = res.current;
				if (
					!now ||
					!confirm(
						`Someone changed ${name} on ${where} meanwhile: it's now version ${now.version}, ${LOCATION_LABEL[now.location].toLowerCase()}. Remove it anyway?`
					)
				) {
					toast.info(`${name} was left as it is now.`);
					return;
				}
				res = await changeScripts({
					siteId,
					pageId,
					change: { kind: 'remove', id: entry.id, expected: now }
				});
			}
			if (res.status === 'gone') toast.info(`${name} was already removed from ${where}.`);
			else toast.success(`Removed ${name} from ${where}.`);
			changedHere = true;
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	async function check(script: RegisteredView) {
		const key = `${script.id}@${script.version}`;
		checks[key] = 'checking';
		try {
			const res = await checkHostedScript({ siteId, id: script.id, version: script.version });
			checks[key] =
				res.status === 'error'
					? res.message
					: res.status === 'same'
						? 'The file is unchanged.'
						: 'The file changed since it was registered: browsers refuse to run it. Register a new version.';
		} catch (e) {
			checks[key] = errorMessage(e);
		}
	}

	function registered(script: { id: string; version: string; isNew: boolean }) {
		changedHere = true;
		// A new script isn't anywhere yet: offer to add it to every page.
		if (script.isNew && canEdit) add(null, false, script.id);
	}

	const attributesText = (s: AppliedScript) =>
		Object.entries(s.attributes)
			.map(([k, v]) => (v ? `${k}="${v}"` : k))
			.join(' ');
</script>

<PageHeader
	title="Custom code"
	description="Scripts on the published site, on every page or on single pages, added through the Webflow app."
>
	{#snippet actions()}
		{#if connected && canEdit}
			<Button size="sm" onclick={() => (registerStart = { of: null })}>
				<Icon name="PlusIcon" />Register script
			</Button>
		{/if}
	{/snippet}
</PageHeader>

{#snippet row(pageId: string | null, s: AppliedScript)}
	{@const newer = newestOf(s.id)}
	<li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
		<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
			<span class="font-medium">{nameOf(s.id)}</span>
			<Badge variant="secondary">{s.version}</Badge>
			<Badge variant="outline">{LOCATION_LABEL[s.location]}</Badge>
			{#if newer && compareVersions(newer, s.version) > 0}
				<span class="text-xs text-muted-foreground">{newer} available</span>
			{/if}
			{#if Object.keys(s.attributes).length}
				<code class="min-w-0 text-xs break-all text-muted-foreground">{attributesText(s)}</code>
			{/if}
		</div>
		{#if canEdit}
			<div class="flex gap-1">
				<Button
					variant="ghost"
					size="sm"
					aria-label="Change {nameOf(s.id)} on {whereOf(pageId)}"
					onclick={() => (applyTarget = { pageId, choosePage: false, editing: s, scriptId: s.id })}
				>
					Change
				</Button>
				<Button
					variant="ghost"
					size="sm"
					aria-label="Remove {nameOf(s.id)} from {whereOf(pageId)}"
					onclick={() => remove(pageId, s)}
				>
					Remove
				</Button>
			</div>
		{/if}
	</li>
{/snippet}

<div class="flex max-w-5xl flex-col gap-4 p-4 md:p-6">
	{#if overviewQ.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="CodeIcon" /></Empty.Media>
				<Empty.Title>Custom code unavailable</Empty.Title>
				<Empty.Description>{errorMessage(overviewQ.error)}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !o}
		<Skeleton class="h-40 w-full" />
	{:else if !o.connected}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="CodeIcon" /></Empty.Media>
				<Empty.Title>Connect the Webflow app</Empty.Title>
				<Empty.Description>
					Webflow only lets an app change a site's custom code, not a site token.
					{o.admin
						? 'Register an app in Webflow and approve it for this site on the Sites page.'
						: 'Ask an owner or admin to connect the Webflow app to this site.'}
				</Empty.Description>
			</Empty.Header>
			{#if o.admin}
				<Empty.Content>
					<Button href="/sites#webflow-app"><Icon name="LinkIcon" />Set up the Webflow app</Button>
				</Empty.Content>
			{/if}
		</Empty.Root>
	{:else}
		<p class="text-sm text-muted-foreground">
			Through {o.appName ?? 'the Webflow app'}{o.authorizedBy
				? `, approved by ${o.authorizedBy.name ?? o.authorizedBy.email ?? 'someone in Webflow'}`
				: ''}. Only scripts added through the app show here, not code pasted into the site's
			settings in Webflow.
		</p>
		{#if o.missingScopes.length}
			<Alert.Root variant="destructive">
				<Icon name="TriangleAlertIcon" />
				<Alert.Title>The app can't reach custom code</Alert.Title>
				<Alert.Description>
					It wasn't given {o.missingScopes.join(' and ')}.
					{o.admin
						? 'Tick them in the app’s settings in Webflow, then approve it again on the Sites page.'
						: 'Ask an owner or admin to approve it again with those scopes.'}
				</Alert.Description>
			</Alert.Root>
		{/if}
		{#if changedHere}
			<Alert.Root>
				<Icon name="InfoIcon" />
				<Alert.Title>Changes go live the next time the site is published</Alert.Title>
				{#if o.canPublish}
					<Alert.Action>
						<Button size="sm" variant="outline" href="/s/{siteId}/publish">
							<Icon name="SendIcon" />Publish
						</Button>
					</Alert.Action>
				{/if}
			</Alert.Root>
		{/if}

		{#if scriptsQ?.error}
			<p class="text-sm text-destructive">{errorMessage(scriptsQ.error)}</p>
		{:else if !data}
			<Skeleton class="h-32 w-full" />
			<Skeleton class="h-32 w-full" />
		{:else}
			<Card.Root>
				<Card.Header>
					<Card.Title>Every page</Card.Title>
					<Card.Description>Scripts on every page of the site, in this order.</Card.Description>
					{#if canEdit && library.length}
						<Card.Action>
							<Button size="sm" variant="outline" onclick={() => add(null, false)}>
								<Icon name="PlusIcon" />Add
							</Button>
						</Card.Action>
					{/if}
				</Card.Header>
				<Card.Content>
					{#if data.site.scripts.length}
						<ul class="divide-y">
							{#each data.site.scripts as s (s.id)}{@render row(null, s)}{/each}
						</ul>
					{:else}
						<p class="text-sm text-muted-foreground">No scripts on every page.</p>
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Single pages</Card.Title>
					<Card.Description>Scripts only on some pages.</Card.Description>
					{#if canEdit && library.length}
						<Card.Action>
							<Button size="sm" variant="outline" onclick={() => add(null, true)}>
								<Icon name="PlusIcon" />Add to a page
							</Button>
						</Card.Action>
					{/if}
				</Card.Header>
				<Card.Content class="flex flex-col gap-4">
					{#each data.pages as block (block.pageId)}
						{@const p = pageOf(block.pageId)}
						<section aria-label={p?.title ?? 'Page'}>
							<h3 class="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
								{p?.title ?? 'A page'}
								<span class="font-normal text-muted-foreground">{p?.path ?? block.pageId}</span>
							</h3>
							<ul class="divide-y">
								{#each block.scripts as s (s.id)}{@render row(block.pageId, s)}{/each}
							</ul>
						</section>
					{:else}
						<p class="text-sm text-muted-foreground">No scripts on single pages.</p>
					{/each}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Registered scripts</Card.Title>
					<Card.Description>
						Scripts the app registered with the site, ready to add. A version can't change once
						registered.
					</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if library.length}
						<ul class="flex flex-col divide-y">
							{#each library as script (script.id)}
								<li class="flex flex-col gap-2 py-3">
									<div class="flex flex-wrap items-center justify-between gap-2">
										<span class="flex flex-wrap items-center gap-2">
											<span class="font-medium">{script.name}</span>
											<Badge variant="outline">
												{script.versions[0].kind === 'inline' ? 'Code' : 'File at an address'}
											</Badge>
										</span>
										{#if canEdit}
											<span class="flex gap-1">
												<Button
													variant="ghost"
													size="sm"
													onclick={() => (registerStart = { of: script.versions[0] })}
												>
													New version
												</Button>
												<Button
													variant="ghost"
													size="sm"
													aria-label="Add {script.name} to the site"
													onclick={() => add(null, false, script.id)}
												>
													Add
												</Button>
											</span>
										{/if}
									</div>
									<ul class="flex flex-col gap-2">
										{#each script.versions as v (v.version)}
											{@const used = usedIn(v.id, v.version)}
											{@const key = `${v.id}@${v.version}`}
											<li class="flex flex-col gap-1 text-sm">
												<span class="flex flex-wrap items-center gap-x-2 gap-y-1">
													<Badge variant="secondary">{v.version}</Badge>
													<span class="text-muted-foreground">
														{v.createdOn
															? `registered ${timeAgo(v.createdOn, clock.now)}`
															: 'registered'}
														· {used.length ? `on ${used.join(', ')}` : 'not used'}
													</span>
												</span>
												{#if v.kind === 'hosted' && v.hostedLocation}
													<span class="flex min-w-0 flex-wrap items-center gap-2">
														<a
															class="min-w-0 text-xs break-all text-muted-foreground hover:underline"
															href={v.hostedLocation}
															target="_blank"
															rel="noopener noreferrer"
														>
															{v.hostedLocation}
														</a>
														<Button
															variant="ghost"
															size="sm"
															disabled={checks[key] === 'checking'}
															onclick={() => check(v)}
														>
															Check the file
														</Button>
													</span>
													{#if checks[key] && checks[key] !== 'checking'}
														<span class="text-xs" role="status">{checks[key]}</span>
													{/if}
												{:else if v.source}
													<details class="text-xs">
														<summary class="cursor-pointer text-muted-foreground">
															Code ({v.source.length} characters)
														</summary>
														<pre
															class="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 font-mono whitespace-pre-wrap">{v.source}</pre>
													</details>
												{/if}
											</li>
										{/each}
									</ul>
								</li>
							{/each}
						</ul>
					{:else}
						<p class="text-sm text-muted-foreground">
							No scripts registered yet{canEdit ? ': register one to add it to the site.' : '.'}
						</p>
					{/if}
				</Card.Content>
			</Card.Root>
		{/if}
	{/if}
</div>

{#if data}
	<ApplyDialog
		{siteId}
		bind:target={applyTarget}
		registered={data.registered}
		{pages}
		{lists}
		onpublishnote={() => (changedHere = true)}
	/>
	<RegisterDialog
		{siteId}
		bind:start={registerStart}
		registered={data.registered}
		{placesOf}
		onregistered={registered}
	/>
{/if}
