<script lang="ts">
	import LiveUpdates from '#lib/components/sites/live-updates.svelte';
	import WebflowApp from '#lib/components/sites/webflow-app.svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		checkToken,
		connectSites,
		disconnectSite,
		listConnectedSites
	} from '#lib/remote/sites.remote.js';

	const connected = listConnectedSites();
	const realtime = getRealtime();
	live(
		() => realtime.deployment,
		() => [topics.sites],
		() => connected.refresh()
	);

	let token = $state('');
	let region = $state<'us' | 'eu'>('us');
	let busy = $state(false);
	let inspection = $state<Awaited<ReturnType<typeof checkToken>> | null>(null);
	let selected = $state<string[]>([]);
	const granted = $derived(new Set(inspection?.scopes ?? []));

	async function check(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			inspection = await checkToken({ token, region });
			selected = inspection.sites.map((s) => s.id);
		} catch (e) {
			inspection = null;
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function connect() {
		busy = true;
		try {
			const { connected: n } = await connectSites({ token, region, siteIds: selected });
			toast.success(`Connected ${n} site${n === 1 ? '' : 's'}.`);
			token = '';
			inspection = null;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function disconnect(id: string, name: string) {
		if (!confirm(`Disconnect ${name}? People lose access to it here; nothing changes in Webflow.`))
			return;
		try {
			await disconnectSite(id);
			toast.success(`Disconnected ${name}.`);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
</script>

<PageHeader title="Sites" />
<div class="flex max-w-4xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Connect a Webflow site</Card.Title>
			<Card.Description>
				In Webflow, open the site's settings, go to <strong>
					Apps &amp; integrations → API access
				</strong>, and generate a token with the scopes below. The token is encrypted before it is
				stored and is never shown to clients.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			<form onsubmit={check}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="token">Site API token</Field.Label>
						<Input
							id="token"
							type="password"
							autocomplete="off"
							spellcheck={false}
							bind:value={token}
							required
						/>
					</Field.Field>
					<Field.Set>
						<Field.Legend variant="label">Region</Field.Legend>
						<RadioGroup.Root bind:value={region} class="flex gap-4">
							<Field.Field orientation="horizontal">
								<RadioGroup.Item value="us" id="region-us" /><Field.Label
									for="region-us"
									class="font-normal"
								>
									US (webflow.com)
								</Field.Label>
							</Field.Field>
							<Field.Field orientation="horizontal">
								<RadioGroup.Item value="eu" id="region-eu" /><Field.Label
									for="region-eu"
									class="font-normal"
								>
									EU (eu.webflow.com)
								</Field.Label>
							</Field.Field>
						</RadioGroup.Root>
					</Field.Set>
					{#if inspection}
						<Field.Set>
							<Field.Legend variant="label">Sites this token can reach</Field.Legend>
							{#each inspection.sites as site (site.id)}
								<Field.Field orientation="horizontal">
									<Checkbox
										id="site-{site.id}"
										checked={selected.includes(site.id)}
										onCheckedChange={(c) =>
											(selected = c
												? [...selected, site.id]
												: selected.filter((x) => x !== site.id))}
									/>
									<Field.Label for="site-{site.id}" class="font-normal">
										{site.displayName}
									</Field.Label>
								</Field.Field>
							{:else}
								<p class="text-sm text-muted-foreground">
									This token does not grant access to any site.
								</p>
							{/each}
						</Field.Set>
					{/if}
					<div class="flex gap-2">
						<Button type="submit" variant={inspection ? 'outline' : 'default'} disabled={busy}>
							<Icon name="SearchIcon" />Check token
						</Button>
						{#if inspection?.sites.length}
							<Button type="button" disabled={busy || selected.length === 0} onclick={connect}>
								<Icon name="LinkIcon" />Connect selected
							</Button>
						{/if}
					</div>
				</Field.Group>
			</form>
		</Card.Content>
		<Card.Footer class="flex-col items-start gap-2">
			<p class="text-sm font-medium">
				Scopes{inspection ? ' granted by this token' : ' to tick when generating the token'}
			</p>
			{#if connected.ready}
				<ul class="grid w-full gap-1.5 text-sm sm:grid-cols-2">
					{#each connected.current.scopeGroups as group (group.scope)}
						<li class="flex items-start gap-2">
							{#if inspection}
								<Icon
									name={granted.has(group.scope) ? 'CheckIcon' : 'XIcon'}
									class={granted.has(group.scope)
										? 'mt-0.5 size-4 text-primary'
										: 'mt-0.5 size-4 text-muted-foreground'}
								/>
							{:else}
								<Icon name="KeyIcon" class="mt-0.5 size-4 text-muted-foreground" />
							{/if}
							<span>
								<code class="text-xs">{group.scope}</code>
								<span class="text-muted-foreground">{group.unlocks}</span>
							</span>
						</li>
					{/each}
				</ul>
			{:else}
				<Skeleton class="h-24 w-full" />
			{/if}
		</Card.Footer>
	</Card.Root>

	<Card.Root>
		<Card.Header><Card.Title>Connected sites</Card.Title></Card.Header>
		<Card.Content>
			{#if connected.error}
				<p class="text-sm text-destructive">{errorMessage(connected.error)}</p>
			{:else if !connected.ready}
				<div class="flex flex-col gap-3">
					{#each [1, 2] as i (i)}<Skeleton class="h-8 w-full" />{/each}
				</div>
			{:else if connected.current.sites.length}
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Site</Table.Head><Table.Head>Region</Table.Head><Table.Head>
								Scopes
							</Table.Head><Table.Head></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each connected.current.sites as site (site.id)}
							<Table.Row>
								<Table.Cell>
									<a class="font-medium hover:underline" href="/s/{site.id}">{site.name}</a>
								</Table.Cell>
								<Table.Cell>
									<Badge variant="secondary">{site.region.toUpperCase()}</Badge>
								</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">
									{site.scopes.length} scopes
								</Table.Cell>
								<Table.Cell class="text-end">
									<LiveUpdates siteId={site.id} siteName={site.name} />
									<Button variant="ghost" size="sm" onclick={() => disconnect(site.id, site.name)}>
										<Icon name="Trash2Icon" />Disconnect
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{:else}
				<p class="text-sm text-muted-foreground">No sites connected yet.</p>
			{/if}
		</Card.Content>
	</Card.Root>

	<WebflowApp hasEu={!!connected.current?.sites.some((s) => s.region === 'eu')} />
</div>
