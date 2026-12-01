<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import InviteLink from '#lib/components/people/invite-link.svelte';
	import SiteRoleSelect from '#lib/components/people/site-role-select.svelte';
	import { SITE_ROLES } from '#lib/access.js';
	import { listGroups } from '#lib/remote/groups.remote.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		addSitePerson,
		changeSiteRole,
		removeSiteGroup,
		setSiteGroup,
		listInvites,
		listSiteMembers,
		regenerateInvite,
		removeSitePerson,
		revokeInvite
	} from '#lib/remote/people.remote.js';
	import type { SiteRole } from '#lib/types.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const siteId = $derived(page.params.siteId!);
	const members = $derived(listSiteMembers(siteId));
	const invites = $derived(listInvites(siteId));
	const realtime = getRealtime();

	live(
		() => realtime.site,
		() => [topics.siteMembers(siteId)],
		() => Promise.all([members.refresh(), invites.refresh()])
	);

	const online = $derived(new Set((realtime.site?.presence ?? []).map((p) => p.userId)));

	let addOpen = $state(false);
	let email = $state('');
	let role = $state<SiteRole>('editor');
	let groupToAdd = $state('');
	let groupRole = $state<SiteRole>('editor');
	let groupRoleId = $state<string | null>(null);
	const allGroups = $derived(members.current?.canManageGroups ? listGroups() : null);
	let roleId = $state<string | null>(null);
	let busy = $state(false);
	let link = $state<{ url: string; email: string } | null>(null);

	async function add(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			const result = await addSitePerson({ siteId, email, role, roleId });
			if (result.kind === 'added') {
				toast.success(`${result.name} now has access.`);
				addOpen = false;
			} else {
				link = { url: result.url, email };
			}
			email = '';
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function run<T>(action: () => Promise<T>, success?: string) {
		try {
			const result = await action();
			if (success) toast.success(success);
			return result;
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	const roleLabel = (r: string | null) => SITE_ROLES.find((x) => x.value === r)?.label ?? r ?? '';
	const date = (iso: string) =>
		new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
</script>

<PageHeader title="People">
	{#snippet actions()}
		<Button size="sm" onclick={() => ((addOpen = true), (link = null))}>
			<Icon name="PlusIcon" />Add person
		</Button>
	{/snippet}
</PageHeader>

<div class="flex max-w-4xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>People on {members.current?.site.name ?? 'this site'}</Card.Title>
			<Card.Description>
				Each person's role on this site. Changes apply immediately, including in their open tabs.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if members.error}
				<p class="text-sm text-destructive">{errorMessage(members.error)}</p>
			{:else if !members.ready}
				<div class="flex flex-col gap-3">
					{#each [1, 2, 3] as i (i)}
						<div class="flex items-center gap-3">
							<Skeleton class="size-8 rounded-full" /><Skeleton class="h-4 flex-1" /><Skeleton
								class="h-7 w-32"
							/>
						</div>
					{/each}
				</div>
			{:else if members.current.members.length === 0}
				<p class="text-sm text-muted-foreground">Nobody has been added to this site yet.</p>
			{:else}
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Person</Table.Head><Table.Head>Role</Table.Head><Table.Head>
								Added
							</Table.Head><Table.Head></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each members.current.members as m (m.userId)}
							<Table.Row>
								<Table.Cell>
									<div class="flex items-center gap-2">
										<span
											class="size-2 shrink-0 rounded-full {online.has(m.userId)
												? 'bg-emerald-500'
												: 'bg-muted'}"
											title={online.has(m.userId) ? 'Online now' : 'Offline'}
										></span>
										<div class="flex min-w-0 flex-col">
											<span class="truncate font-medium">
												{m.name}{m.userId === data.user.id ? ' (you)' : ''}
											</span>
											<span class="truncate text-xs text-muted-foreground">{m.email}</span>
										</div>
										{#if m.disabled}<Badge variant="outline">Disabled</Badge>{/if}
									</div>
								</Table.Cell>
								<Table.Cell class="w-44">
									<SiteRoleSelect
										size="sm"
										value={m.role}
										roleId={m.roleId}
										roles={members.current.roles}
										onchange={(next: SiteRole, nextId: string | null) =>
											run(
												() =>
													changeSiteRole({ siteId, userId: m.userId, role: next, roleId: nextId }),
												`${m.name} is now ${(nextId
													? (members.current?.roles.find((r) => r.id === nextId)?.name ?? '')
													: roleLabel(next)
												).toLowerCase()}.`
											)}
									/>
								</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">{date(m.addedAt)}</Table.Cell>
								<Table.Cell class="text-end">
									<Button
										variant="ghost"
										size="sm"
										onclick={() => {
											if (confirm(`Remove ${m.name} from this site?`)) {
												void run(
													() => removeSitePerson({ siteId, userId: m.userId }),
													`${m.name} no longer has access.`
												);
											}
										}}
									>
										<Icon name="Trash2Icon" />Remove
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
		{#if members.current?.admins.length}
			<Card.Footer class="text-xs text-muted-foreground">
				Also with access as {members.current.admins.length === 1 ? 'an admin' : 'admins'}: {members.current.admins
					.map((a) => a.name)
					.join(', ')}.
			</Card.Footer>
		{/if}
	</Card.Root>

	{#if members.current && (members.current.groups.length || members.current.canManageGroups)}
		<Card.Root>
			<Card.Header>
				<Card.Title>Groups</Card.Title>
				<Card.Description>
					Everyone in a group gets its role on this site. Groups are managed under Settings.
				</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-3">
				{#each members.current.groups as g (g.groupId)}
					<div class="flex flex-wrap items-center gap-3">
						<Icon name="LayersIcon" class="size-4 text-muted-foreground" />
						<span class="font-medium">{g.name}</span>
						<span class="text-xs text-muted-foreground">
							{g.members}
							{g.members === 1 ? 'person' : 'people'}
						</span>
						<div class="ms-auto flex items-center gap-2">
							<SiteRoleSelect
								size="sm"
								value={g.role}
								roleId={g.roleId}
								roles={members.current.roles}
								disabled={!members.current.canManageGroups}
								onchange={(next: SiteRole, nextId: string | null) =>
									run(
										() => setSiteGroup({ siteId, groupId: g.groupId, role: next, roleId: nextId }),
										`${g.name}'s role changed.`
									)}
							/>
							{#if members.current.canManageGroups}
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label="Remove {g.name} from this site"
									onclick={() =>
										run(
											() => removeSiteGroup({ siteId, groupId: g.groupId }),
											`${g.name} no longer has access.`
										)}
								>
									<Icon name="XIcon" />
								</Button>
							{/if}
						</div>
					</div>
				{:else}
					<p class="text-sm text-muted-foreground">No groups have access to this site.</p>
				{/each}
				{#if members.current.canManageGroups}
					{@const available = (allGroups?.current?.groups ?? []).filter(
						(g) => !members.current?.groups.some((x) => x.groupId === g.id)
					)}
					{#if available.length}
						<form
							class="flex flex-wrap items-center gap-2 border-t pt-3"
							onsubmit={(e) => {
								e.preventDefault();
								if (!groupToAdd) return;
								void run(
									() =>
										setSiteGroup({
											siteId,
											groupId: groupToAdd,
											role: groupRole,
											roleId: groupRoleId
										}),
									'Group added.'
								);
								groupToAdd = '';
							}}
						>
							<select
								class="h-8 rounded-md border bg-transparent px-2 text-sm"
								aria-label="Group to add"
								bind:value={groupToAdd}
							>
								<option value="">Add a group…</option>
								{#each available as g (g.id)}
									<option value={g.id}>{g.name}</option>
								{/each}
							</select>
							<SiteRoleSelect
								size="sm"
								bind:value={groupRole}
								bind:roleId={groupRoleId}
								roles={members.current.roles}
							/>
							<Button type="submit" size="sm" variant="outline" disabled={!groupToAdd}>Add</Button>
						</form>
					{/if}
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}

	{#if invites.current?.length}
		<Card.Root>
			<Card.Header>
				<Card.Title>Pending invites</Card.Title>
				<Card.Description>People who haven't accepted yet.</Card.Description>
			</Card.Header>
			<Card.Content class="flex flex-col gap-3">
				{#if link}<InviteLink url={link.url} email={link.email} />{/if}
				<Table.Root>
					<Table.Body>
						{#each invites.current as invite (invite.id)}
							<Table.Row>
								<Table.Cell class="font-medium">{invite.email}</Table.Cell>
								<Table.Cell>{roleLabel(invite.siteRole)}</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">
									Expires {date(invite.expiresAt)}
								</Table.Cell>
								<Table.Cell class="text-end">
									<Button
										variant="ghost"
										size="sm"
										onclick={async () => {
											const result = await run(() => regenerateInvite(invite.id));
											if (result) link = { url: result.url, email: invite.email };
										}}
									>
										<Icon name="RotateCcwIcon" />New link
									</Button>
									<Button
										variant="ghost"
										size="sm"
										onclick={() => run(() => revokeInvite(invite.id), 'Invite revoked.')}
									>
										<Icon name="XIcon" />Revoke
									</Button>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</Card.Content>
		</Card.Root>
	{/if}
</div>

<Dialog.Root bind:open={addOpen}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Add someone to {members.current?.site.name ?? 'this site'}</Dialog.Title>
			<Dialog.Description>
				If they already have an account they get access straight away. Otherwise you get an invite
				link to send them.
			</Dialog.Description>
		</Dialog.Header>
		{#if link}
			<InviteLink url={link.url} email={link.email} />
			<Dialog.Footer>
				<Button onclick={() => ((addOpen = false), (link = null))}>Done</Button>
			</Dialog.Footer>
		{:else}
			<form onsubmit={add}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="person-email">Email</Field.Label>
						<Input id="person-email" type="email" bind:value={email} required autocomplete="off" />
					</Field.Field>
					<Field.Field>
						<Field.Label for="person-role">Role</Field.Label>
						<SiteRoleSelect
							id="person-role"
							bind:value={role}
							bind:roleId
							roles={members.current?.roles ?? []}
						/>
						<Field.Description>
							{roleId
								? 'A role made for this site.'
								: SITE_ROLES.find((r) => r.value === role)?.description}
						</Field.Description>
					</Field.Field>
					<Dialog.Footer>
						<Button type="submit" disabled={busy || !email}>
							{busy ? 'Adding…' : 'Add person'}
						</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
