<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		addGroupMember,
		createGroup,
		deleteGroup,
		listGroups,
		removeGroupMember,
		renameGroup
	} from '#lib/remote/groups.remote.js';

	const groups = listGroups();
	const realtime = getRealtime();
	live(
		() => realtime.deployment,
		() => [topics.groups, topics.users],
		() => groups.refresh()
	);

	let name = $state('');
	let adding = $state<Record<string, string>>({});

	async function run<T>(action: () => Promise<T>, success?: string) {
		try {
			const result = await action();
			if (success) toast.success(success);
			return result;
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
</script>

<PageHeader
	title="Groups"
	description="Teams of people, such as a client's staff. Give a group a role on a site from that site's People page, and everyone in it gets that role."
/>
<div class="flex flex-col gap-4 p-4 md:p-6">
	<form
		class="flex max-w-md gap-2"
		onsubmit={(e) => {
			e.preventDefault();
			void run(() => createGroup(name), `${name} created.`).then(() => (name = ''));
		}}
	>
		<Input placeholder="New group name, e.g. Acme Co" bind:value={name} aria-label="Group name" />
		<Button type="submit" disabled={!name.trim()}><Icon name="PlusIcon" />Create</Button>
	</form>

	{#if groups.error}
		<p class="text-sm text-destructive">{errorMessage(groups.error)}</p>
	{:else if !groups.current}
		<div class="grid gap-4 md:grid-cols-2">
			{#each [1, 2] as i (i)}
				<Card.Root>
					<Card.Header><Skeleton class="h-5 w-32" /><Skeleton class="h-4 w-48" /></Card.Header>
				</Card.Root>
			{/each}
		</div>
	{:else if groups.current.groups.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LayersIcon" /></Empty.Media>
				<Empty.Title>No groups yet</Empty.Title>
				<Empty.Description>Create one above, then add people to it.</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="grid gap-4 md:grid-cols-2">
			{#each groups.current.groups as g (g.id)}
				{@const others = groups.current.people.filter(
					(p) => !g.members.some((m) => m.userId === p.id)
				)}
				<Card.Root>
					<Card.Header>
						<Card.Title>
							<input
								class="w-full rounded bg-transparent outline-none focus:ring-2 focus:ring-ring"
								value={g.name}
								aria-label="Group name"
								onchange={(e) =>
									run(
										() => renameGroup({ groupId: g.id, name: e.currentTarget.value }),
										'Renamed.'
									)}
							/>
						</Card.Title>
						<Card.Description>
							{g.members.length}
							{g.members.length === 1 ? 'person' : 'people'} · on {g.sites}
							{g.sites === 1 ? 'site' : 'sites'}
						</Card.Description>
						<Card.Action>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Delete {g.name}"
								onclick={() => {
									if (
										confirm(`Delete ${g.name}? Its members lose the access the group gave them.`)
									) {
										void run(() => deleteGroup(g.id), `${g.name} deleted.`);
									}
								}}
							>
								<Icon name="Trash2Icon" />
							</Button>
						</Card.Action>
					</Card.Header>
					<Card.Content class="flex flex-col gap-3">
						<div class="flex flex-wrap gap-1.5">
							{#each g.members as m (m.userId)}
								<Badge variant="secondary" class="gap-1 pe-1">
									{m.name}
									<button
										type="button"
										class="rounded-sm p-0.5 hover:bg-foreground/10"
										aria-label="Remove {m.name} from {g.name}"
										onclick={() =>
											run(() => removeGroupMember({ groupId: g.id, userId: m.userId }))}
									>
										<Icon name="XIcon" class="size-3" />
									</button>
								</Badge>
							{:else}
								<span class="text-sm text-muted-foreground">Nobody yet.</span>
							{/each}
						</div>
						{#if others.length}
							<div class="flex gap-2">
								<select
									class="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm"
									aria-label="Person to add to {g.name}"
									bind:value={adding[g.id]}
								>
									<option value="">Add a person…</option>
									{#each others as p (p.id)}
										<option value={p.id}>{p.name} ({p.email})</option>
									{/each}
								</select>
								<Button
									size="sm"
									variant="outline"
									disabled={!adding[g.id]}
									onclick={() =>
										run(() => addGroupMember({ groupId: g.id, userId: adding[g.id] })).then(
											() => (adding[g.id] = '')
										)}
								>
									Add
								</Button>
							</div>
						{/if}
					</Card.Content>
				</Card.Root>
			{/each}
		</div>
	{/if}
</div>
