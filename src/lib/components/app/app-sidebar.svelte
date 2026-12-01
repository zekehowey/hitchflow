<script lang="ts">
	import { page } from '$app/state';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import Icon from '#lib/components/icon.svelte';
	import BrandLogo from '#lib/components/brand-logo.svelte';
	import type { IconName } from '#lib/icons/names.js';
	import type { SiteSummary } from '#lib/types.js';
	import SiteSwitcher from './site-switcher.svelte';
	import NavUser from './nav-user.svelte';

	let {
		sites,
		user,
		isAdmin
	}: {
		sites: SiteSummary[];
		user: { name: string; email: string; role: string };
		isAdmin: boolean;
	} = $props();

	const current = $derived(sites.find((s) => s.id === page.params.siteId) ?? null);

	type NavItem = { title: string; href?: string; icon: IconName; soon?: string };
	const siteNav = $derived<NavItem[]>(
		current
			? [
					{ title: 'Overview', href: `/s/${current.id}`, icon: 'LayoutDashboardIcon' },
					{ title: 'CMS', icon: 'DatabaseIcon', soon: 'Phase 2' },
					{ title: 'Pages & SEO', icon: 'FileTextIcon', soon: 'Phase 5' },
					{ title: 'Assets', icon: 'ImageIcon', soon: 'Phase 2' },
					{ title: 'Forms', icon: 'InboxIcon', soon: 'Phase 5' },
					{ title: 'Review', icon: 'MessageSquareIcon', soon: 'Phase 4' },
					{ title: 'People', icon: 'UsersIcon', soon: 'Phase 1' }
				]
			: []
	);
	const adminNav: NavItem[] = [
		{ title: 'Sites', href: '/sites', icon: 'GlobeIcon' },
		{ title: 'Branding', href: '/settings/branding', icon: 'PaletteIcon' },
		{ title: 'Users & roles', icon: 'ShieldIcon', soon: 'Phase 1' }
	];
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
		<SiteSwitcher {sites} {current} canManage={isAdmin} />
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
