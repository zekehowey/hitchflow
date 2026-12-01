<script lang="ts">
	import { setMode, userPrefersMode } from 'mode-watcher';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Sidebar from '#lib/components/ui/sidebar/index.js';
	import * as Avatar from '#lib/components/ui/avatar/index.js';
	import { useSidebar } from '#lib/components/ui/sidebar/index.js';
	import Icon from '#lib/components/icon.svelte';

	let { user }: { user: { name: string; email: string } } = $props();
	const sidebar = useSidebar();
	const initials = $derived(
		user.name
			.split(/\s+/)
			.map((p) => p[0])
			.join('')
			.slice(0, 2)
			.toUpperCase()
	);
	let logoutForm: HTMLFormElement;
</script>

<form method="POST" action="/logout" bind:this={logoutForm} hidden></form>
<Sidebar.Menu>
	<Sidebar.MenuItem>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton size="lg" class="data-[state=open]:bg-sidebar-accent" {...props}>
						<Avatar.Root class="size-8 rounded-lg">
							<Avatar.Fallback class="rounded-lg">{initials}</Avatar.Fallback>
						</Avatar.Root>
						<div class="grid flex-1 text-start text-sm leading-tight">
							<span class="truncate font-medium">{user.name}</span>
							<span class="truncate text-xs text-muted-foreground">{user.email}</span>
						</div>
						<Icon name="ChevronsUpDownIcon" class="ms-auto size-4" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="w-(--bits-dropdown-menu-anchor-width) min-w-56"
				side={sidebar.isMobile ? 'bottom' : 'right'}
				align="end"
				sideOffset={4}
			>
				<DropdownMenu.Label class="text-xs text-muted-foreground">Appearance</DropdownMenu.Label>
				<DropdownMenu.RadioGroup
					value={userPrefersMode.current}
					onValueChange={(v) => setMode(v as 'light' | 'dark' | 'system')}
				>
					<DropdownMenu.RadioItem value="light">
						<Icon name="SunIcon" />Light
					</DropdownMenu.RadioItem>
					<DropdownMenu.RadioItem value="dark"><Icon name="MoonIcon" />Dark</DropdownMenu.RadioItem>
					<DropdownMenu.RadioItem value="system">
						<Icon name="MonitorIcon" />System
					</DropdownMenu.RadioItem>
				</DropdownMenu.RadioGroup>
				<DropdownMenu.Separator />
				<DropdownMenu.Item>
					{#snippet child({ props })}
						<a href="/account" {...props}><Icon name="UserIcon" />Account</a>
					{/snippet}
				</DropdownMenu.Item>
				<DropdownMenu.Item onSelect={() => logoutForm.requestSubmit()}>
					<Icon name="LogOutIcon" />Sign out
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
