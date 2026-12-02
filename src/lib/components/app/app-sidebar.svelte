<script lang="ts">
	import { page } from '$app/state';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import Icon from '#lib/components/icon.svelte';
	import BrandLogo from '#lib/components/brand-logo.svelte';
	import type { IconName } from '#lib/icons/names.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { isAdminRole, type DeploymentRole } from '#lib/access.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import { approvalsSummary } from '#lib/remote/approvals.remote.js';
	import { appUpdate } from '#lib/remote/updates.remote.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import SiteSwitcher from './site-switcher.svelte';
	import NavUser from './nav-user.svelte';

	let { user }: { user: { name: string; email: string; role: DeploymentRole } } = $props();

	const sitesQuery = getMySites();
	const sites = $derived(sitesQuery.current ?? []);
	const isAdmin = $derived(isAdminRole(user.role));
	const current = $derived(sites.find((s) => s.id === page.params.siteId) ?? null);
	const canManagePeople = $derived(!!current?.can.people);

	type NavItem = {
		title: string;
		href?: string;
		icon: IconName;
		soon?: string;
		badge?: number | string;
	};
	const approvals = $derived(current?.can.modules.cms ? approvalsSummary(current.id) : null);
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => (current ? [topics.approvals(current.id)] : []),
		() => approvals?.refresh()
	);
	const siteNav = $derived<NavItem[]>(
		current
			? [
					{ title: 'Overview', href: `/s/${current.id}`, icon: 'LayoutDashboardIcon' },
					...(current.can.modules.cms
						? [{ title: 'CMS', href: `/s/${current.id}/cms`, icon: 'DatabaseIcon' } as NavItem]
						: []),
					...((current.can.modules.cms || current.can.modules.pages) && (current.languages ?? 0) > 0
						? [
								{
									title: 'Translations',
									href: `/s/${current.id}/translations`,
									icon: 'LanguagesIcon'
								} as NavItem
							]
						: []),
					...(current.can.publishSite
						? [{ title: 'Publish', href: `/s/${current.id}/publish`, icon: 'SendIcon' } as NavItem]
						: []),
					...(current.can.modules.pages
						? [
								{
									title: 'Pages & SEO',
									href: `/s/${current.id}/pages`,
									icon: 'FileTextIcon'
								} as NavItem
							]
						: []),
					...(current.enterprise &&
					(current.enterprise.redirects !== 'none' || current.enterprise.indexing !== 'none')
						? [
								{
									title: 'SEO settings',
									href: `/s/${current.id}/seo`,
									icon: 'FileSearchIcon'
								} as NavItem
							]
						: []),
					...(current.enterprise && (current.enterprise.branches ?? 'none') !== 'none'
						? [
								{
									title: 'Branches',
									href: `/s/${current.id}/branches`,
									icon: 'GitBranchIcon'
								} as NavItem
							]
						: []),
					...(current.can.modules.assets
						? [{ title: 'Assets', href: `/s/${current.id}/assets`, icon: 'ImageIcon' } as NavItem]
						: []),
					...(current.can.modules.forms
						? [{ title: 'Forms', href: `/s/${current.id}/forms`, icon: 'InboxIcon' } as NavItem]
						: []),
					...(current.shop && current.shop.products !== 'none'
						? [
								{
									title: 'Products',
									href: `/s/${current.id}/products`,
									icon: 'PackageIcon'
								} as NavItem
							]
						: []),
					...(current.shop && current.shop.orders !== 'none'
						? [
								{
									title: 'Orders',
									href: `/s/${current.id}/orders`,
									icon: 'ReceiptTextIcon'
								} as NavItem
							]
						: []),
					...(current.analytics?.analyze
						? [
								{
									title: 'Analytics',
									href: `/s/${current.id}/analytics`,
									icon: 'ChartLineIcon'
								} as NavItem
							]
						: []),
					...(current.analytics?.aeo
						? [
								{
									title: 'AI search',
									href: `/s/${current.id}/ai-search`,
									icon: 'SparklesIcon'
								} as NavItem
							]
						: []),
					...(current.analytics?.optimize
						? [
								{
									title: 'Optimize',
									href: `/s/${current.id}/optimize`,
									icon: 'FlaskConicalIcon'
								} as NavItem
							]
						: []),
					...(current.can.modules.review
						? [
								{
									title: 'Review',
									href: `/s/${current.id}/review`,
									icon: 'MessageSquareIcon'
								} as NavItem
							]
						: []),
					...(current.can.modules.cms
						? [
								{
									title: 'Approvals',
									href: `/s/${current.id}/approvals`,
									icon: 'CheckIcon',
									badge: approvals?.current
										? approvals.current.toDecide + approvals.current.mine
										: 0
								} as NavItem
							]
						: []),
					...(canManagePeople
						? [{ title: 'People', href: `/s/${current.id}/people`, icon: 'UsersIcon' } as NavItem]
						: []),
					...(current.enterprise &&
					(current.enterprise.activity ||
						(current.enterprise.members ?? 'none') !== 'none' ||
						current.enterprise.auditLog)
						? [
								{
									title: 'Webflow team',
									href: `/s/${current.id}/team`,
									icon: 'ActivityIcon'
								} as NavItem
							]
						: []),
					...(current.can.roles
						? [{ title: 'Roles', href: `/s/${current.id}/roles`, icon: 'ShieldIcon' } as NavItem]
						: []),
					...(canManagePeople && current.can.modules.review
						? [
								{
									title: 'Integrations',
									href: `/s/${current.id}/integrations`,
									icon: 'WebhookIcon'
								} as NavItem
							]
						: []),
					...(current.customCode && current.customCode !== 'none'
						? [
								{
									title: 'Custom code',
									href: `/s/${current.id}/custom-code`,
									icon: 'CodeIcon'
								} as NavItem
							]
						: []),
					...(current.can.settings
						? [
								{
									title: 'Settings',
									href: `/s/${current.id}/settings`,
									icon: 'SettingsIcon'
								} as NavItem
							]
						: [])
				]
			: []
	);
	// Owners and admins update the deployment, so only they hear about new releases.
	const update = $derived(isAdmin ? appUpdate() : null);
	const adminNav: NavItem[] = $derived([
		{ title: 'Sites', href: '/sites', icon: 'GlobeIcon' },
		{ title: 'Branding', href: '/settings/branding', icon: 'PaletteIcon' },
		{ title: 'Users', href: '/settings/users', icon: 'UsersIcon' },
		{ title: 'Groups', href: '/settings/groups', icon: 'LayersIcon' },
		{ title: 'Audit log', href: '/settings/audit', icon: 'ShieldIcon' },
		{
			title: 'About',
			href: '/settings/about',
			icon: 'InfoIcon',
			badge: update?.current?.status.state === 'available' ? 'New' : undefined
		}
	]);
	const isActive = (href?: string) =>
		!!href && (page.url.pathname === href || page.url.pathname.startsWith(href + '/'));
</script>

{#snippet navGroup(label: string, items: NavItem[])}
	<Sidebar.Group>
		<Sidebar.GroupLabel>{label}</Sidebar.GroupLabel>
		<Sidebar.Menu>
			{#each items as item (item.title)}
				<Sidebar.MenuItem>
					{#if item.href}
						<Sidebar.MenuButton isActive={isActive(item.href)} tooltipContent={item.title}>
							{#snippet child({ props })}
								<a href={item.href} {...props}>
									<Icon name={item.icon} /><span>{item.title}</span>
								</a>
							{/snippet}
						</Sidebar.MenuButton>
						{#if item.badge}
							<Sidebar.MenuBadge>{item.badge}</Sidebar.MenuBadge>
						{/if}
					{:else}
						<Sidebar.MenuButton
							aria-disabled="true"
							class="opacity-60"
							tooltipContent={`${item.title} (${item.soon})`}
						>
							<Icon name={item.icon} /><span>{item.title}</span>
						</Sidebar.MenuButton>
						<Sidebar.MenuBadge>
							<Badge variant="outline" class="text-[0.625rem]">Soon</Badge>
						</Sidebar.MenuBadge>
					{/if}
				</Sidebar.MenuItem>
			{/each}
		</Sidebar.Menu>
	</Sidebar.Group>
{/snippet}

<Sidebar.Root collapsible="icon">
	<Sidebar.Header>
		<a href="/" class="flex h-8 items-center px-2 group-data-[collapsible=icon]:px-0.5">
			<BrandLogo class="group-data-[collapsible=icon]:[&_span:last-child]:hidden" />
		</a>
		{#if sitesQuery.ready}
			<SiteSwitcher {sites} {current} canManage={isAdmin} />
		{:else}
			<div class="flex items-center gap-2 p-2">
				<Skeleton class="size-8 rounded-lg" />
				<div class="flex flex-1 flex-col gap-1.5 group-data-[collapsible=icon]:hidden">
					<Skeleton class="h-3.5 w-28" /><Skeleton class="h-3 w-16" />
				</div>
			</div>
		{/if}
	</Sidebar.Header>
	<Sidebar.Content>
		{#if current}
			{@render navGroup('Site', siteNav)}
		{/if}
		{#if isAdmin}
			{@render navGroup('Settings', adminNav)}
		{/if}
	</Sidebar.Content>
	<Sidebar.Footer>
		<NavUser {user} />
	</Sidebar.Footer>
	<Sidebar.Rail />
</Sidebar.Root>
