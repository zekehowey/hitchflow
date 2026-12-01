<script lang="ts">
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import { useSidebar } from '#lib/components/ui/sidebar/index.js';
	import Icon from '#lib/components/icon.svelte';
	import type { SiteSummary } from '#lib/types.js';

	let {
		sites,
		current,
		canManage
	}: { sites: SiteSummary[]; current: SiteSummary | null; canManage: boolean } = $props();
	const sidebar = useSidebar();
	const initial = (name: string) => name.trim().charAt(0).toUpperCase() || '?';
</script>

<Sidebar.Menu>
	<Sidebar.MenuItem>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton
						{...props}
						size="lg"
						class="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
					>
						<div
							class="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sm font-semibold text-sidebar-primary-foreground"
						>
							{#if current}{initial(current.name)}{:else}<Icon
									name="GlobeIcon"
									class="size-4"
								/>{/if}
						</div>
						<div class="grid flex-1 text-start text-sm leading-tight">
							<span class="truncate font-medium">{current?.name ?? 'Choose a site'}</span>
							<span class="truncate text-xs text-muted-foreground">
								{current
									? (current.shortName ?? 'Webflow site')
									: `${sites.length} site${sites.length === 1 ? '' : 's'}`}
							</span>
						</div>
						<Icon name="ChevronsUpDownIcon" class="ms-auto" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="w-(--bits-dropdown-menu-anchor-width) min-w-56"
				align="start"
				side={sidebar.isMobile ? 'bottom' : 'right'}
				sideOffset={4}
			>
				<DropdownMenu.Label class="text-xs text-muted-foreground">Sites</DropdownMenu.Label>
				{#each sites as site (site.id)}
					<DropdownMenu.Item class="gap-2 p-2">
						{#snippet child({ props })}
							<a href="/s/{site.id}" {...props}>
								<div
									class="flex size-6 items-center justify-center rounded-md border text-xs font-semibold"
								>
									{initial(site.name)}
								</div>
								<span class="truncate">{site.name}</span>
								{#if site.id === current?.id}<Icon name="CheckIcon" class="ms-auto size-4" />{/if}
							</a>
						{/snippet}
					</DropdownMenu.Item>
				{:else}
					<div class="px-2 py-1.5 text-xs text-muted-foreground">No sites yet.</div>
				{/each}
				{#if canManage}
					<DropdownMenu.Separator />
					<DropdownMenu.Item class="gap-2 p-2">
						{#snippet child({ props })}
							<a href="/sites" {...props}>
								<div class="flex size-6 items-center justify-center rounded-md border">
									<Icon name="PlusIcon" class="size-4" />
								</div>
								<span class="font-medium text-muted-foreground">Connect a site</span>
							</a>
						{/snippet}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
