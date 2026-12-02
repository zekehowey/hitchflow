<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { timeAgo } from '#lib/time.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { markRead, myNotifications } from '#lib/remote/notifications.remote.js';

	const userId = $derived((page.data.user as { id?: string } | null)?.id ?? null);
	const data = myNotifications();
	const realtime = getRealtime();
	live(
		() => realtime.deployment,
		() => (userId ? [topics.notifications(userId)] : []),
		() => data.refresh()
	);
	let open = $state(false);
	const unread = $derived(data.current?.unread ?? 0);

	async function follow(item: { id: string; href: string | null; read: boolean }) {
		open = false;
		if (!item.read) void markRead({ ids: [item.id] });
		if (item.href) await goto(item.href);
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="ghost"
				size="icon-sm"
				class="relative"
				aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
			>
				<Icon name="BellIcon" />
				{#if unread}
					<span
						class="absolute -end-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[0.6rem] font-semibold text-primary-foreground"
						aria-hidden="true"
					>
						{unread > 99 ? '99+' : unread}
					</span>
				{/if}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="end" class="w-96 p-0">
		<div class="flex items-center justify-between border-b px-3 py-2">
			<span class="text-sm font-medium">Notifications</span>
			{#if unread}
				<Button size="xs" variant="ghost" onclick={() => markRead({})}>Mark all read</Button>
			{/if}
		</div>
		<ul class="max-h-96 overflow-y-auto" aria-label="Notifications">
			{#each data.current?.items ?? [] as item (item.id)}
				<li>
					<button
						type="button"
						class={[
							'flex w-full gap-2 border-b px-3 py-2 text-start text-sm hover:bg-muted/60',
							!item.read && 'bg-primary/5'
						]}
						onclick={() => follow(item)}
					>
						<span
							class={[
								'mt-1.5 size-2 shrink-0 rounded-full',
								item.read ? 'bg-transparent' : 'bg-primary'
							]}
						></span>
						<span class="flex min-w-0 flex-col gap-0.5">
							<span class="line-clamp-2">{item.title}</span>
							{#if item.body}<span class="line-clamp-2 text-xs text-muted-foreground">
									{item.body}
								</span>{/if}
							<span class="text-xs text-muted-foreground">{timeAgo(item.createdAt)}</span>
						</span>
					</button>
				</li>
			{:else}
				<li class="p-6 text-center text-sm text-muted-foreground">
					{data.current ? "You're all caught up." : 'Loading…'}
				</li>
			{/each}
		</ul>
		<div class="flex justify-end px-3 py-2">
			<Button
				size="xs"
				variant="ghost"
				href="/account/notifications"
				onclick={() => (open = false)}
			>
				<Icon name="SettingsIcon" />Settings
			</Button>
		</div>
	</Popover.Content>
</Popover.Root>
