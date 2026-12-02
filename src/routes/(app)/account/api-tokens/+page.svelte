<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { getTheme } from '#lib/theme/theme-state.svelte.js';
	import { createApiToken, myApiTokens, revokeApiToken } from '#lib/remote/api-tokens.remote.js';

	type Access = 'read' | 'write';
	const ACCESS: Record<Access, { label: string; hint: string }> = {
		read: { label: 'Read only', hint: 'Reads sites, reviews and comment threads.' },
		write: {
			label: 'Read and reply',
			hint: 'Also replies to threads and marks them in progress or resolved.'
		}
	};

	const theme = getTheme();
	const tokens = myApiTokens();
	const data = $derived(tokens.current);
	const endpoint = $derived(`${page.url.origin}/api/mcp`);
	// The name agents list the server under: the product's name as a slug.
	const serverName = $derived(
		theme.brand.productName
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '') || 'reviews'
	);

	// ------------------------------------------------------------------ create
	let formOpen = $state(false);
	let name = $state('');
	let access = $state<Access>('write');
	let allSites = $state(true);
	let siteIds = $state<string[]>([]);
	let expires = $state('90');
	let saving = $state(false);
	/** The token just made, shown once. */
	let created = $state<{ name: string; token: string } | null>(null);
	let client = $state('claude');

	function startCreate() {
		name = '';
		access = 'write';
		allSites = true;
		siteIds = [];
		expires = '90';
		formOpen = true;
	}

	async function create(e: SubmitEvent) {
		e.preventDefault();
		saving = true;
		try {
			const result = await createApiToken({
				name,
				access,
				siteIds: allSites ? null : siteIds,
				expiresInDays: expires === 'never' ? null : (Number(expires) as 7 | 30 | 90 | 365)
			});
			formOpen = false;
			created = { name, token: result.token };
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			saving = false;
		}
	}

	function revoke(token: { id: string; name: string }) {
		if (!confirm(`Revoke “${token.name}”? Tools using it stop working at once.`)) return;
		revokeApiToken(token.id)
			.then(() => toast.success('Token revoked.'))
			.catch((err) => toast.error(errorMessage(err)));
	}

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied.');
		} catch {
			toast.error('Copy it from the box instead.');
		}
	}

	const sitesLabel = (ids: string[] | null) => {
		if (!ids) return 'All your sites';
		const names = ids.map((id) => data?.sites.find((s) => s.id === id)?.name ?? 'A removed site');
		return names.join(', ');
	};
	const expired = (at: string | null) => !!at && new Date(at).getTime() <= clock.now;

	// ------------------------------------------------------------------ setup snippets
	const snippets = (endpoint: string, token: string) => ({
		claude: `claude mcp add --transport http ${serverName} ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`,
		cursor: JSON.stringify(
			{
				mcpServers: {
					[serverName]: { url: endpoint, headers: { Authorization: `Bearer ${token}` } }
				}
			},
			null,
			2
		),
		vscode: JSON.stringify(
			{
				servers: {
					[serverName]: {
						type: 'http',
						url: endpoint,
						headers: { Authorization: `Bearer ${token}` }
					}
				}
			},
			null,
			2
		)
	});
	const CLIENTS = [
		{ id: 'claude', label: 'Claude Code', where: 'Run in your project:' },
		{ id: 'cursor', label: 'Cursor', where: 'Add to .cursor/mcp.json:' },
		{ id: 'vscode', label: 'VS Code', where: 'Add to .vscode/mcp.json:' }
	] as const;
</script>

{#snippet setup(token: string)}
	{@const s = snippets(endpoint, token)}
	<Tabs.Root bind:value={client}>
		<Tabs.List>
			{#each CLIENTS as c (c.id)}<Tabs.Trigger value={c.id}>{c.label}</Tabs.Trigger>{/each}
		</Tabs.List>
		{#each CLIENTS as c (c.id)}
			<Tabs.Content value={c.id} class="flex flex-col gap-2">
				<p class="text-sm text-muted-foreground">{c.where}</p>
				<div class="relative">
					<pre class="overflow-x-auto rounded-md bg-muted p-3 pr-12 text-xs"><code>{s[c.id]}</code
						></pre>
					<Button
						size="icon-sm"
						variant="ghost"
						class="absolute top-1.5 right-1.5"
						aria-label="Copy the {c.label} setup"
						onclick={() => copy(s[c.id])}
					>
						<Icon name="CopyIcon" />
					</Button>
				</div>
			</Tabs.Content>
		{/each}
	</Tabs.Root>
{/snippet}

<PageHeader title="API tokens" crumbs={[{ label: 'Account', href: '/account' }]}>
	{#snippet actions()}
		<Button size="sm" onclick={startCreate} disabled={!data}>
			<Icon name="PlusIcon" />New token
		</Button>
	{/snippet}
</PageHeader>

<div class="flex max-w-3xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Connect a coding agent</Card.Title>
			<Card.Description>
				Agents such as Claude Code, Cursor and VS Code can read review comments through MCP, then
				reply and resolve threads as they fix them. A token acts as you, with your permissions on
				each site.
			</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-2">
			<Field.Label for="mcp-endpoint">MCP server address</Field.Label>
			<div class="flex gap-2">
				{#if data}
					<Input id="mcp-endpoint" readonly value={endpoint} class="font-mono" />
					<Button variant="outline" onclick={() => copy(endpoint)}>
						<Icon name="CopyIcon" />Copy
					</Button>
				{:else}
					<Skeleton class="h-8 w-full" />
				{/if}
			</div>
			<p class="text-xs text-muted-foreground">
				Send the token as <code class="font-mono">Authorization: Bearer …</code>. Make a token below
				to see the setup for your agent.
			</p>
		</Card.Content>
	</Card.Root>

	{#if tokens.error}
		<p class="text-sm text-destructive">{errorMessage(tokens.error)}</p>
	{:else if !data}
		<Skeleton class="h-32 w-full rounded-xl" />
	{:else if !data.tokens.length}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="KeyIcon" /></Empty.Media>
				<Empty.Title>No tokens yet</Empty.Title>
				<Empty.Description>
					Make one for each agent or machine, so you can revoke it alone.
				</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button size="sm" onclick={startCreate}><Icon name="PlusIcon" />New token</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<Card.Root>
			<Card.Header>
				<Card.Title>Your tokens</Card.Title>
				<Card.Description>Revoked tokens stop working at once.</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col divide-y">
				{#each data.tokens as token (token.id)}
					<div class="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
						<div class="flex min-w-0 flex-1 flex-col gap-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="font-medium">{token.name}</span>
								<Badge variant="outline">{ACCESS[token.access].label}</Badge>
								{#if expired(token.expiresAt)}<Badge variant="destructive">Expired</Badge>{/if}
							</div>
							<p class="font-mono text-xs text-muted-foreground">{token.prefix}…</p>
							<p class="text-xs text-muted-foreground">
								{sitesLabel(token.siteIds)} ·
								<span title={token.expiresAt ? formatDateTime(token.expiresAt) : undefined}>
									{token.expiresAt
										? `${expired(token.expiresAt) ? 'Expired' : 'Expires'} ${formatDateTime(token.expiresAt)}`
										: 'Never expires'}
								</span>
								·
								<span title={formatDateTime(token.lastUsedAt)}>
									{token.lastUsedAt
										? `Used ${timeAgo(token.lastUsedAt, clock.now)}`
										: 'Not used yet'}
								</span>
							</p>
						</div>
						<Button
							size="sm"
							variant="ghost"
							class="text-destructive"
							onclick={() => revoke(token)}
						>
							<Icon name="Trash2Icon" />Revoke
						</Button>
					</div>
				{/each}
			</Card.Content>
		</Card.Root>
	{/if}
</div>

<Dialog.Root bind:open={formOpen}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>New API token</Dialog.Title>
			<Dialog.Description>{ACCESS[access].hint}</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={create}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="token-name">Name</Field.Label>
					<Input
						id="token-name"
						bind:value={name}
						placeholder="e.g. Claude Code on my laptop"
						maxlength={80}
						required
					/>
				</Field.Field>
				<Field.Field>
					<Field.Label>Access</Field.Label>
					<ToggleGroup.Root
						type="single"
						variant="outline"
						size="sm"
						value={access}
						onValueChange={(v: string) => {
							if (v) access = v as Access;
						}}
						aria-label="Access"
					>
						{#each Object.entries(ACCESS) as [value, a] (value)}
							<ToggleGroup.Item {value}>{a.label}</ToggleGroup.Item>
						{/each}
					</ToggleGroup.Root>
				</Field.Field>
				<Field.Set>
					<Field.Legend variant="label">Sites</Field.Legend>
					<Field.Field orientation="horizontal">
						<Checkbox
							id="token-all-sites"
							checked={allSites}
							onCheckedChange={(on: boolean) => (allSites = on)}
						/>
						<Field.Label for="token-all-sites" class="font-normal">
							All my sites, including ones I'm added to later
						</Field.Label>
					</Field.Field>
					{#if !allSites}
						<div class="flex max-h-48 flex-col gap-2 overflow-y-auto pl-6">
							{#each data?.sites ?? [] as site (site.id)}
								<Field.Field orientation="horizontal">
									<Checkbox
										id="token-site-{site.id}"
										checked={siteIds.includes(site.id)}
										onCheckedChange={(on: boolean) =>
											(siteIds = on ? [...siteIds, site.id] : siteIds.filter((x) => x !== site.id))}
									/>
									<Field.Label for="token-site-{site.id}" class="font-normal">
										{site.name}
										{#if !site.review}<span class="text-muted-foreground">(no Review)</span>{/if}
									</Field.Label>
								</Field.Field>
							{/each}
						</div>
					{/if}
				</Field.Set>
				<Field.Field>
					<Field.Label for="token-expires">Expires</Field.Label>
					<NativeSelect.Root id="token-expires" bind:value={expires}>
						<NativeSelect.Option value="7">In 7 days</NativeSelect.Option>
						<NativeSelect.Option value="30">In 30 days</NativeSelect.Option>
						<NativeSelect.Option value="90">In 90 days</NativeSelect.Option>
						<NativeSelect.Option value="365">In a year</NativeSelect.Option>
						<NativeSelect.Option value="never">Never</NativeSelect.Option>
					</NativeSelect.Root>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={saving || !name.trim() || (!allSites && !siteIds.length)}>
						{#if saving}<Spinner />{/if}
						Make token
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root open={!!created} onOpenChange={(o: boolean) => !o && (created = null)}>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>Token for “{created?.name}”</Dialog.Title>
			<Dialog.Description>
				Copy it now: it won't be shown again. Keep it out of files you commit.
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex gap-2">
			<Input readonly value={created?.token ?? ''} aria-label="API token" class="font-mono" />
			<Button variant="outline" onclick={() => created && copy(created.token)}>
				<Icon name="CopyIcon" />Copy
			</Button>
		</div>
		{#if created}{@render setup(created.token)}{/if}
		<Dialog.Footer>
			<Button onclick={() => (created = null)}>Done</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
