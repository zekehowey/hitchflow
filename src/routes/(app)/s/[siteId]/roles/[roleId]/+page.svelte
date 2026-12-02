<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import RuleDetails from '#lib/components/roles/rule-details.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { deleteRole, getRole, updateRole } from '#lib/remote/roles.remote.js';
	import {
		MODULES,
		type Access,
		type CollectionRule,
		type Module,
		type Policy,
		type WriteMode,
		seesEnterprise,
		seesShop
	} from '#lib/permissions/policy.js';

	const siteId = $derived(page.params.siteId!);
	const roleId = $derived(page.params.roleId!);
	const role = $derived(getRole({ siteId, roleId }));
	const data = $derived(role.current);

	let name = $state('');
	let description = $state('');
	let policy = $state<Policy | null>(null);
	let saved = $state('');
	let loadedFor = '';
	const snapshot = () => JSON.stringify({ name, description, policy });
	$effect(() => {
		const current = data;
		untrack(() => {
			if (!current || loadedFor === `${current.id}:${current.updatedAt}`) return;
			loadedFor = `${current.id}:${current.updatedAt}`;
			name = current.name;
			description = current.description ?? '';
			policy = structuredClone(current.policy);
			saved = snapshot();
		});
	});
	const dirty = $derived(!!policy && snapshot() !== saved);

	const MODULE_LABELS: Record<Module, string> = {
		cms: 'CMS',
		assets: 'Assets',
		pages: 'Pages & SEO',
		forms: 'Forms',
		review: 'Review and comments',
		analytics: 'Analytics, AI search and Optimize (read-only)'
	};
	const SITE_SWITCHES = [
		['people', 'Manage people on this site'],
		['roles', 'Manage roles on this site'],
		['sync', 'Sync the CMS from Webflow'],
		['publishSite', 'Publish the whole site'],
		['settings', 'Change site settings: fonts, Google tags and Webflow webhooks']
	] as const;

	// Languages: every one, or only those ticked. Tags no longer on the site stay listed until
	// someone unticks them.
	const languageChoices = $derived.by(() => {
		const onSite = data?.locales ?? [];
		const picked = policy && policy.locales !== 'all' ? policy.locales : [];
		const extra = picked
			.filter((tag) => !onSite.some((l) => l.tag.toLowerCase() === tag.toLowerCase()))
			.map((tag) => ({ tag, displayName: tag, primary: false, gone: true }));
		return [...onSite.map((l) => ({ ...l, gone: false })), ...extra];
	});
	const pickedLanguage = (tag: string) =>
		!!policy &&
		policy.locales !== 'all' &&
		policy.locales.some((l) => l.toLowerCase() === tag.toLowerCase());
	function setLanguageMode(mode: string) {
		if (!policy) return;
		policy.locales = mode === 'all' ? 'all' : [];
	}
	function toggleLanguage(tag: string, on: boolean) {
		if (!policy || policy.locales === 'all') return;
		const rest = policy.locales.filter((l) => l.toLowerCase() !== tag.toLowerCase());
		policy.locales = on ? [...rest, tag] : rest;
	}

	/** The rule being detailed in the side sheet: a collection id, or 'default'. */
	let detail = $state<string | null>(null);
	const detailFields = $derived(
		detail && detail !== 'default'
			? (data?.collections.find((c) => c.id === detail)?.fields ?? [])
			: []
	);

	function customize(collectionId: string) {
		if (!policy) return;
		policy.cms.collections[collectionId] = structuredClone($state.snapshot(policy.cms.default));
	}
	function reset(collectionId: string) {
		if (!policy) return;
		delete policy.cms.collections[collectionId];
	}
	function setAccess(r: CollectionRule, access: Access) {
		r.access = access;
		if (access !== 'edit') {
			r.create = r.publish = r.archive = r.delete = false;
		}
	}
	const itemsLabel = (r: CollectionRule) =>
		r.items.some((s) => s.kind === 'all')
			? 'All'
			: r.items.map((s) => (s.kind === 'own' ? 'Their own' : 'Matching')).join(' or ');
	const restricted = (r: CollectionRule) =>
		Object.values(r.fields).filter((m) => m !== (r.access === 'edit' ? 'edit' : 'read')).length;

	let busy = $state(false);
	async function save() {
		if (!policy) return;
		busy = true;
		try {
			await updateRole({
				siteId,
				roleId,
				name,
				description: description || null,
				policy: $state.snapshot(policy)
			});
			saved = snapshot();
			toast.success('Role saved. People with it see the change straight away.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
	async function remove() {
		if (!confirm(`Delete ${name}? Anyone with it falls back to the preset it was based on.`))
			return;
		try {
			const { fallback } = await deleteRole({ siteId, roleId });
			saved = snapshot();
			toast.success(`Deleted. Its holders are now ${fallback.toLowerCase()}s.`);
			await goto(`/s/${siteId}/roles`, { replace: true });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	beforeNavigate((nav) => {
		if (dirty && nav.type !== 'leave' && !confirm('Leave without saving this role?')) nav.cancel();
	});
</script>

{#snippet ruleCells(r: CollectionRule)}
	<Table.Cell>
		<NativeSelect.Root
			size="sm"
			value={r.access}
			aria-label="Access"
			onchange={(e: Event) => setAccess(r, (e.currentTarget as HTMLSelectElement).value as Access)}
		>
			<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
			<NativeSelect.Option value="view">View</NativeSelect.Option>
			<NativeSelect.Option value="edit">Edit</NativeSelect.Option>
		</NativeSelect.Root>
	</Table.Cell>
	{#each ['create', 'publish', 'archive', 'delete'] as const as action (action)}
		<Table.Cell class="text-center">
			<Checkbox
				aria-label={action}
				checked={r[action]}
				disabled={r.access !== 'edit'}
				onCheckedChange={(v) => (r[action] = v === true)}
			/>
		</Table.Cell>
	{/each}
	<Table.Cell>
		<NativeSelect.Root
			size="sm"
			value={r.writeMode}
			disabled={r.access !== 'edit'}
			aria-label="How changes go live"
			onchange={(e: Event) =>
				(r.writeMode = (e.currentTarget as HTMLSelectElement).value as WriteMode)}
		>
			<NativeSelect.Option value="direct">Directly</NativeSelect.Option>
			<NativeSelect.Option value="approval">After approval</NativeSelect.Option>
			<NativeSelect.Option value="draft">Drafts only</NativeSelect.Option>
		</NativeSelect.Root>
	</Table.Cell>
{/snippet}

<PageHeader title={name || 'Role'} crumbs={[{ label: 'Roles', href: `/s/${siteId}/roles` }]}>
	{#snippet actions()}
		{#if data}
			<Button size="sm" variant="ghost" onclick={remove}><Icon name="Trash2Icon" />Delete</Button>
			<Button size="sm" disabled={!dirty || busy} onclick={save}>
				<Icon name="SaveIcon" />Save
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if role.error}
		<p class="text-sm text-destructive">{errorMessage(role.error)}</p>
	{:else if !data || !policy}
		<Skeleton class="h-32 w-full" /><Skeleton class="h-64 w-full" />
	{:else}
		<Card.Root>
			<Card.Content class="grid gap-4 md:grid-cols-2">
				<div class="grid gap-2">
					<Label for="role-name">Name</Label>
					<Input id="role-name" bind:value={name} />
				</div>
				<div class="grid gap-2">
					<Label for="role-description">Description</Label>
					<Textarea id="role-description" bind:value={description} class="min-h-9" />
				</div>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title>On this site</Card.Title>
				<Card.Description>Which parts of Hitchflow people with this role can use.</Card.Description>
			</Card.Header>
			<Card.Content class="grid gap-3 sm:grid-cols-2">
				{#each MODULES as m (m)}
					<div class="flex items-center gap-2">
						<Switch id="mod-{m}" bind:checked={policy.modules[m]} />
						<Label for="mod-{m}" class="font-normal">{MODULE_LABELS[m]}</Label>
					</div>
				{/each}
				{#if policy.modules.pages}
					<div class="flex items-center gap-2">
						<Switch id="site-editPages" bind:checked={policy.editPages} />
						<Label for="site-editPages" class="font-normal">
							Change pages: titles, addresses, SEO and page translations
						</Label>
					</div>
				{/if}
				{#each SITE_SWITCHES as [key, label] (key)}
					<div class="flex items-center gap-2">
						<Switch id="site-{key}" bind:checked={policy[key]} />
						<Label for="site-{key}" class="font-normal">{label}</Label>
					</div>
				{/each}
				{#if policy.publishSite}
					<div class="flex items-center gap-2">
						<Label for="site-domains" class="font-normal">Publish to</Label>
						<NativeSelect.Root id="site-domains" size="sm" bind:value={policy.siteDomains}>
							<NativeSelect.Option value="all">Any of the site's domains</NativeSelect.Option>
							<NativeSelect.Option value="staging">
								The webflow.io staging address only
							</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
				{/if}
			</Card.Content>
		</Card.Root>

		{#if languageChoices.length > 1 || policy.locales !== 'all'}
			<Card.Root>
				<Card.Header>
					<Card.Title>Languages</Card.Title>
					<Card.Description>
						Which languages people with this role can change content in. Give a translator their
						language only, and the original stays as it is. Everyone can read every language.
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-3">
					<div class="flex flex-wrap items-center gap-2">
						<Label for="role-languages" class="font-normal">Change content in</Label>
						<NativeSelect.Root
							id="role-languages"
							size="sm"
							bind:value={
								() => (policy?.locales === 'all' ? 'all' : 'some'), (mode) => setLanguageMode(mode)
							}
						>
							<NativeSelect.Option value="all">Every language</NativeSelect.Option>
							<NativeSelect.Option value="some">Only these languages</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					{#if policy.locales !== 'all'}
						<div class="grid gap-2 sm:grid-cols-2">
							{#each languageChoices as lang (lang.tag)}
								<div class="flex items-center gap-2">
									<Checkbox
										id="lang-{lang.tag}"
										checked={pickedLanguage(lang.tag)}
										onCheckedChange={(on) => toggleLanguage(lang.tag, on === true)}
									/>
									<Label for="lang-{lang.tag}" class="font-normal">
										{lang.displayName}
										<span class="text-muted-foreground">
											({lang.tag}{lang.primary ? ', primary' : ''}{lang.gone
												? ', not on this site'
												: ''})
										</span>
									</Label>
								</div>
							{/each}
						</div>
						{#if policy.locales.length === 0}
							<p class="text-sm text-amber-700 dark:text-amber-400">
								With no language ticked, this role can't change any content.
							</p>
						{/if}
					{/if}
				</Card.Content>
			</Card.Root>
		{/if}

		{#if data.shop || seesShop(policy)}
			<Card.Root>
				<Card.Header>
					<Card.Title>Shop</Card.Title>
					<Card.Description>
						The site's Webflow Ecommerce products and orders.{data.shop
							? ''
							: ' This site has no shop at the moment, so these rights do nothing yet.'}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="shop-products">Products</Label>
						<NativeSelect.Root
							id="shop-products"
							size="sm"
							bind:value={
								() => policy?.ecommerce.products ?? 'none',
								(v) => {
									if (!policy) return;
									policy.ecommerce.products = v;
									if (v === 'none') policy.ecommerce.stock = false;
								}
							}
						>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">See products</NativeSelect.Option>
							<NativeSelect.Option value="edit">Edit products and prices</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					<div class="flex items-center gap-2 sm:self-end sm:pb-1.5">
						<Switch
							id="shop-stock"
							disabled={policy.ecommerce.products === 'none'}
							bind:checked={policy.ecommerce.stock}
						/>
						<Label for="shop-stock" class="font-normal">Change stock levels</Label>
					</div>
					<div class="grid gap-1.5">
						<Label for="shop-orders">Orders</Label>
						<NativeSelect.Root
							id="shop-orders"
							size="sm"
							bind:value={
								() => policy?.ecommerce.orders ?? 'none',
								(v) => {
									if (!policy) return;
									policy.ecommerce.orders = v;
									if (v === 'none') policy.ecommerce.refunds = false;
								}
							}
						>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">See orders and customers</NativeSelect.Option>
							<NativeSelect.Option value="edit">Add tracking and fulfil orders</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					<div class="flex items-center gap-2 sm:self-end sm:pb-1.5">
						<Switch
							id="shop-refunds"
							disabled={policy.ecommerce.orders === 'none'}
							bind:checked={policy.ecommerce.refunds}
						/>
						<Label for="shop-refunds" class="font-normal">Refund orders</Label>
					</div>
					{#if policy.ecommerce.orders !== 'none'}
						<p class="text-sm text-muted-foreground sm:col-span-2">
							Orders include customers' names, emails and addresses.
						</p>
					{/if}
				</Card.Content>
			</Card.Root>
		{/if}

		{#if data.enterprise || seesEnterprise(policy)}
			<Card.Root>
				<Card.Header>
					<Card.Title>SEO settings</Card.Title>
					<Card.Description>
						Webflow Enterprise settings for search engines and AI crawlers.{data.enterprise
							? ''
							: " This site isn't on Enterprise at the moment, so these rights do nothing yet."}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="seo-redirects">Redirects</Label>
						<NativeSelect.Root
							id="seo-redirects"
							size="sm"
							bind:value={policy.enterprise.redirects}
						>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">See redirects</NativeSelect.Option>
							<NativeSelect.Option value="edit">
								Add, change and remove redirects
							</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					<div class="grid gap-1.5">
						<Label for="seo-indexing">robots.txt, llms.txt, sitemap and well-known files</Label>
						<NativeSelect.Root id="seo-indexing" size="sm" bind:value={policy.enterprise.indexing}>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">See them</NativeSelect.Option>
							<NativeSelect.Option value="edit">Change them</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					{#if policy.enterprise.indexing === 'edit'}
						<p class="text-sm text-muted-foreground sm:col-span-2">
							A mistake in robots.txt can keep search engines away from the whole site.
						</p>
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Webflow team</Card.Title>
					<Card.Description>
						What people change in Webflow, and who can work on the site there. Webflow access is
						separate from access here.
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4 sm:grid-cols-2">
					<div class="flex items-center gap-2 sm:self-end sm:pb-1.5">
						<Switch id="team-activity" bind:checked={policy.enterprise.activity} />
						<Label for="team-activity" class="font-normal">
							See the site's activity in Webflow
						</Label>
					</div>
					<div class="grid gap-1.5">
						<Label for="team-members">Members in Webflow</Label>
						<NativeSelect.Root id="team-members" size="sm" bind:value={policy.enterprise.members}>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">
								See who has access and their role
							</NativeSelect.Option>
							<NativeSelect.Option value="edit">Give, change and remove access</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					{#if policy.enterprise.members === 'edit'}
						<p class="text-sm text-muted-foreground sm:col-span-2">
							People with this right can make anyone in the Webflow workspace a site manager of this
							site, with full control of it in Webflow.
						</p>
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header>
					<Card.Title>Branches</Card.Title>
					<Card.Description>
						Copies of pages designers change in Webflow without touching the live design, on
						workspaces with page branching.
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="branches-access">Branches</Label>
						<NativeSelect.Root
							id="branches-access"
							size="sm"
							bind:value={policy.enterprise.branches}
						>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">
								See branches and their previews
							</NativeSelect.Option>
							<NativeSelect.Option value="edit">
								Make, update, preview and delete branches
							</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					<div class="flex items-center gap-2 sm:self-end sm:pb-1.5">
						<Switch
							id="branches-merge"
							bind:checked={policy.enterprise.mergeBranches}
							disabled={policy.enterprise.branches === 'none'}
						/>
						<Label for="branches-merge" class="font-normal">Merge branches into main</Label>
					</div>
					{#if policy.enterprise.mergeBranches && policy.enterprise.branches !== 'none'}
						<p class="text-sm text-muted-foreground sm:col-span-2">
							Merging changes the main design. Visitors see it the next time the site is published.
						</p>
					{/if}
				</Card.Content>
			</Card.Root>
		{/if}

		{#if data.customCode || policy.customCode !== 'none'}
			<Card.Root>
				<Card.Header>
					<Card.Title>Custom code</Card.Title>
					<Card.Description>
						Scripts added to the published site through the Webflow app.
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="custom-code-access">Custom code</Label>
						<NativeSelect.Root id="custom-code-access" size="sm" bind:value={policy.customCode}>
							<NativeSelect.Option value="none">Hidden</NativeSelect.Option>
							<NativeSelect.Option value="view">See the site's scripts</NativeSelect.Option>
							<NativeSelect.Option value="edit">
								Register, add, change and remove scripts
							</NativeSelect.Option>
						</NativeSelect.Root>
					</div>
					{#if policy.customCode === 'edit'}
						<p class="text-sm text-muted-foreground sm:self-end">
							Scripts run for every visitor of the published site. Give this only to people you
							trust with the site's code.
						</p>
					{/if}
				</Card.Content>
			</Card.Root>
		{/if}

		<Card.Root class={policy.modules.cms ? '' : 'opacity-60'}>
			<Card.Header>
				<Card.Title>CMS collections</Card.Title>
				<Card.Description>
					Set the rule for every collection, then customize any collection that needs its own. Open
					a row's details for field rules, which items they get, quotas and rich text limits.
				</Card.Description>
			</Card.Header>
			<Card.Content class="overflow-x-auto">
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Collection</Table.Head>
							<Table.Head class="w-28">Access</Table.Head>
							<Table.Head class="text-center">Create</Table.Head>
							<Table.Head class="text-center">Publish</Table.Head>
							<Table.Head class="text-center">Archive</Table.Head>
							<Table.Head class="text-center">Delete</Table.Head>
							<Table.Head class="w-36">Changes go live</Table.Head>
							<Table.Head>Details</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						<Table.Row>
							<Table.Cell class="font-medium">Every other collection</Table.Cell>
							{@render ruleCells(policy.cms.default)}
							<Table.Cell>
								<Button variant="ghost" size="sm" onclick={() => (detail = 'default')}>
									{itemsLabel(policy.cms.default)} items<Icon name="ChevronRightIcon" />
								</Button>
							</Table.Cell>
						</Table.Row>
						{#each data.collections as c (c.id)}
							{@const r = policy.cms.collections[c.id]}
							<Table.Row>
								<Table.Cell class="font-medium">{c.displayName}</Table.Cell>
								{#if r}
									{@render ruleCells(r)}
									<Table.Cell>
										<div class="flex items-center gap-1">
											<Button variant="ghost" size="sm" onclick={() => (detail = c.id)}>
												{itemsLabel(r)} items{restricted(r)
													? ` · ${restricted(r)} field rules`
													: ''}
												<Icon name="ChevronRightIcon" />
											</Button>
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label="Use the rule for every other collection"
												title="Use the rule for every other collection"
												onclick={() => reset(c.id)}
											>
												<Icon name="RotateCcwIcon" />
											</Button>
										</div>
									</Table.Cell>
								{:else}
									<Table.Cell colspan={6} class="text-sm text-muted-foreground">
										Same as every other collection
									</Table.Cell>
									<Table.Cell>
										<Button variant="outline" size="sm" onclick={() => customize(c.id)}>
											Customize
										</Button>
									</Table.Cell>
								{/if}
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</Card.Content>
		</Card.Root>
	{/if}
</div>

<Sheet.Root open={detail !== null} onOpenChange={(o) => !o && (detail = null)}>
	<Sheet.Content class="w-full overflow-y-auto sm:max-w-md">
		<Sheet.Header>
			<Sheet.Title>
				{detail === 'default'
					? 'Every other collection'
					: (data?.collections.find((c) => c.id === detail)?.displayName ?? '')}
			</Sheet.Title>
			<Sheet.Description>Changes apply when you save the role.</Sheet.Description>
		</Sheet.Header>
		{#if policy && detail}
			{#if detail === 'default'}
				<RuleDetails bind:rule={policy.cms.default} fields={[]} />
			{:else if policy.cms.collections[detail]}
				<RuleDetails bind:rule={policy.cms.collections[detail]} fields={detailFields} />
			{/if}
		{/if}
	</Sheet.Content>
</Sheet.Root>
