<script lang="ts">
	// The optional Webflow app on the Sites page: what to register in Webflow, its client ID and
	// secret, approving it for sites, and the authorizations it has.
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import {
		disconnectWebflowGrant,
		removeWebflowApp,
		saveWebflowApp,
		webflowAppSettings
	} from '#lib/remote/webflow-app.remote.js';

	let { hasEu = false }: { hasEu?: boolean } = $props();

	const settings = webflowAppSettings();
	let region = $state<'us' | 'eu'>('us');
	let clientId = $state('');
	let clientSecret = $state('');
	let busy = $state(false);
	let editing = $state(false);

	const current = $derived(settings.current?.apps[region] ?? null);
	const redirectUri = $derived(
		settings.current ? `${page.url.origin}${settings.current.callbackPath}` : ''
	);
	const showRegions = $derived(hasEu || !!settings.current?.apps.eu);

	// The answer from Webflow, sent back to this page by the callback.
	const REASONS: Record<string, string> = {
		state:
			'The approval didn’t match a request from this browser (it may have taken over 10 minutes). Try again.',
		code: 'Webflow didn’t send a code back. Try again.',
		credentials: 'Save the app’s client ID and secret first.',
		client:
			'Webflow refused the app’s client ID or secret. Check them against the app’s settings in Webflow.',
		unreachable: 'Could not reach Webflow. Try again in a moment.',
		exchange:
			'Webflow refused to swap the code for a token. Check the redirect URI in the app’s settings matches the one shown here.',
		token: 'Webflow gave a token the app couldn’t use. Try again.',
		unknown: 'Something went wrong connecting the app. Try again.'
	};
	const result = $derived.by(() => {
		const q = page.url.searchParams;
		const app = q.get('app');
		if (app === 'connected') {
			const n = Number(q.get('sites') ?? 0);
			const elsewhere = Number(q.get('elsewhere') ?? 0);
			const missing = q.get('missing');
			return {
				ok: n > 0 && !missing,
				title: n
					? `The app now reaches ${n} connected site${n === 1 ? '' : 's'}.`
					: 'The app was approved, but for none of the sites connected here.',
				detail: [
					elsewhere
						? `It can also reach ${elsewhere} site${elsewhere === 1 ? '' : 's'} not connected here.`
						: '',
					missing
						? `It wasn’t given ${missing.replace(' ', ' and ')}: tick them in the app’s settings in Webflow and connect again.`
						: ''
				]
					.filter(Boolean)
					.join(' ')
			};
		}
		if (app === 'denied') {
			return { ok: false, title: 'The app wasn’t approved in Webflow.', detail: '' };
		}
		if (app === 'error') {
			return {
				ok: false,
				title: 'The app couldn’t be connected.',
				detail: REASONS[q.get('reason') ?? ''] ?? REASONS.unknown
			};
		}
		return null;
	});

	function dismiss() {
		void goto('/sites', { replaceState: true });
	}

	function edit() {
		clientId = current?.clientId ?? '';
		clientSecret = '';
		editing = true;
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (
			current &&
			clientId.trim() !== current.clientId &&
			!confirm(
				'This is a different app. Sites approved for the old one lose their custom code access until they’re approved for this one.'
			)
		) {
			return;
		}
		busy = true;
		try {
			const { disconnected } = await saveWebflowApp({ region, clientId, clientSecret });
			toast.success(
				disconnected
					? `Saved. ${disconnected} site${disconnected === 1 ? '' : 's'} need approving for the new app.`
					: 'Saved the Webflow app.'
			);
			editing = false;
			clientSecret = '';
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function remove() {
		if (
			!confirm(
				'Remove the Webflow app? Its authorizations are revoked, and custom code can no longer be changed here. Scripts already on the sites stay.'
			)
		) {
			return;
		}
		busy = true;
		try {
			await removeWebflowApp(region);
			toast.success('Removed the Webflow app.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function disconnect(id: string, sites: number) {
		if (
			!confirm(
				`Disconnect this authorization? It is revoked in Webflow${sites ? ` and ${sites} site${sites === 1 ? '' : 's'} lose custom code here` : ''}. Scripts already on the sites stay.`
			)
		) {
			return;
		}
		try {
			await disconnectWebflowGrant(id);
			toast.success('Disconnected.');
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	function copy(text: string) {
		void navigator.clipboard.writeText(text).then(() => toast.success('Copied.'));
	}
</script>

<Card.Root id="webflow-app" class="scroll-mt-20">
	<Card.Header>
		<Card.Title>
			Webflow app <span class="font-normal text-muted-foreground">(optional)</span>
		</Card.Title>
		<Card.Description>
			A site's custom code (scripts on the whole site or on single pages) can only be changed by a
			Webflow app, not with a site token. Register an app for this deployment in Webflow, then
			approve it for your sites.
		</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-5">
		{#if result}
			<Alert.Root variant={result.ok ? 'default' : 'destructive'}>
				<Icon name={result.ok ? 'CircleCheckIcon' : 'TriangleAlertIcon'} />
				<Alert.Title>{result.title}</Alert.Title>
				{#if result.detail}<Alert.Description>{result.detail}</Alert.Description>{/if}
				<Alert.Action>
					<Button variant="ghost" size="sm" onclick={dismiss}>Dismiss</Button>
				</Alert.Action>
			</Alert.Root>
		{/if}

		{#if settings.error}
			<p class="text-sm text-destructive">{errorMessage(settings.error)}</p>
		{:else if !settings.current}
			<Skeleton class="h-40 w-full" />
		{:else}
			{@const s = settings.current}
			{#if showRegions}
				<Field.Set>
					<Field.Legend variant="label">Region</Field.Legend>
					<RadioGroup.Root
						bind:value={() => region, (r) => ((region = r), (editing = false))}
						class="flex gap-4"
					>
						<Field.Field orientation="horizontal">
							<RadioGroup.Item value="us" id="app-region-us" />
							<Field.Label for="app-region-us" class="font-normal">US (webflow.com)</Field.Label>
						</Field.Field>
						<Field.Field orientation="horizontal">
							<RadioGroup.Item value="eu" id="app-region-eu" />
							<Field.Label for="app-region-eu" class="font-normal">EU (eu.webflow.com)</Field.Label>
						</Field.Field>
					</RadioGroup.Root>
					<Field.Description>
						Sites hosted in the EU need an app registered on eu.webflow.com.
					</Field.Description>
				</Field.Set>
			{/if}

			{#if !current || editing}
				<ol class="flex list-decimal flex-col gap-3 ps-5 text-sm">
					<li>
						In Webflow, open <strong>Workspace settings → Apps &amp; integrations → Develop</strong>
						and create an app with the <strong>Data client (REST API)</strong> building block.
					</li>
					<li class="flex flex-col gap-1.5">
						<span>Set its redirect URI to:</span>
						<span class="flex min-w-0 items-center gap-2">
							<code class="min-w-0 rounded bg-muted px-2 py-1 text-xs break-all">
								{redirectUri}
							</code>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Copy the redirect URI"
								onclick={() => copy(redirectUri)}
							>
								<Icon name="CopyIcon" />
							</Button>
						</span>
					</li>
					<li class="flex flex-col gap-1.5">
						<span>Tick exactly these scopes:</span>
						<span class="flex flex-wrap gap-1.5">
							{#each s.scopes as scope (scope)}<Badge variant="secondary">
									<code>{scope}</code>
								</Badge>{/each}
						</span>
					</li>
					<li>Paste the app's client ID and secret here.</li>
				</ol>
				<form onsubmit={save} class="flex flex-col gap-4">
					<Field.Group class="grid gap-4 sm:grid-cols-2">
						<Field.Field>
							<Field.Label for="app-client-id">Client ID</Field.Label>
							<Input
								id="app-client-id"
								autocomplete="off"
								spellcheck={false}
								bind:value={clientId}
								required
							/>
						</Field.Field>
						<Field.Field>
							<Field.Label for="app-client-secret">Client secret</Field.Label>
							<Input
								id="app-client-secret"
								type="password"
								autocomplete="off"
								spellcheck={false}
								placeholder={current ? 'Saved; leave empty to keep it' : ''}
								bind:value={clientSecret}
								required={!current}
							/>
							<Field.Description>Encrypted before it's stored.</Field.Description>
						</Field.Field>
					</Field.Group>
					<div class="flex flex-wrap gap-2">
						<Button type="submit" disabled={busy}><Icon name="KeyIcon" />Save app</Button>
						{#if editing}
							<Button type="button" variant="ghost" onclick={() => (editing = false)}>
								Cancel
							</Button>
						{/if}
					</div>
				</form>
			{:else}
				<div class="flex flex-wrap items-center justify-between gap-3">
					<p class="min-w-0 text-sm">
						Client ID <code class="rounded bg-muted px-1.5 py-0.5 text-xs break-all">
							{current.clientId}
						</code>
					</p>
					<div class="flex flex-wrap gap-2">
						<form method="post" action="/oauth/webflow/start">
							<input type="hidden" name="region" value={region} />
							<Button type="submit"><Icon name="LinkIcon" />Approve for sites in Webflow</Button>
						</form>
						<Button variant="outline" onclick={edit}><Icon name="PencilIcon" />Change</Button>
						<Button variant="ghost" disabled={busy} onclick={remove}>
							<Icon name="Trash2Icon" />Remove
						</Button>
					</div>
				</div>
				<p class="text-sm text-muted-foreground">
					Webflow asks which sites (or workspace) the app may reach. Approve it again any time to
					add sites.
				</p>
			{/if}

			{@const grants = s.grants.filter((g) => g.region === region)}
			{#if grants.length}
				<div class="flex flex-col gap-3">
					<h3 class="text-sm font-medium">Authorizations</h3>
					<ul class="flex flex-col divide-y rounded-md border">
						{#each grants as g (g.id)}
							<li class="flex flex-wrap items-start justify-between gap-3 p-3">
								<div class="flex min-w-0 flex-col gap-1 text-sm">
									<span class="font-medium">{g.appName ?? 'Webflow app'}</span>
									<span class="text-muted-foreground">
										Approved by {g.authorizedBy?.name ??
											g.authorizedBy?.email ??
											'someone in Webflow'}{g.authorizedBy?.name && g.authorizedBy.email
											? ` (${g.authorizedBy.email})`
											: ''}
									</span>
									<span>
										{#each g.sites as site, i (site.id)}<a
												class="hover:underline"
												href="/s/{site.id}/custom-code"
											>
												{site.name}
											</a>{i < g.sites.length - 1 ? ', ' : ''}{:else}<span
												class="text-muted-foreground"
											>
												No site connected here
											</span>{/each}{g.elsewhere ? ` · ${g.elsewhere} more not connected here` : ''}
									</span>
									{#if g.missingScopes.length}
										<span class="text-destructive">
											Missing {g.missingScopes.join(' and ')}: tick them in the app's settings and
											approve again.
										</span>
									{/if}
								</div>
								<Button variant="ghost" size="sm" onclick={() => disconnect(g.id, g.sites.length)}>
									Disconnect
								</Button>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
			{@const unreached = s.unreached.filter((u) => u.region === region)}
			{#if current && unreached.length}
				<p class="text-sm text-muted-foreground">
					Not reached by the app yet: {unreached.map((u) => u.name).join(', ')}.
				</p>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>
