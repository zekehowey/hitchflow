<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import InviteLink from '#lib/components/people/invite-link.svelte';
	import SiteRoleSelect from '#lib/components/people/site-role-select.svelte';
	import {
		DEPLOYMENT_ROLES,
		assignableDeploymentRoles,
		canManageUser,
		type DeploymentRole
	} from '#lib/access.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import {
		changeUserRole,
		inviteUser,
		listInvites,
		listUsers,
		regenerateInvite,
		removeUser,
		revokeInvite,
		setUserDisabled
	} from '#lib/remote/people.remote.js';
	import type { SiteRole } from '#lib/types.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const me = $derived({ id: data.user.id, role: data.user.role });
	const users = listUsers();
	const invites = listInvites(undefined);
	const sites = getMySites();
	const realtime = getRealtime();

	live(
		() => realtime.deployment,
		() => [topics.users, topics.invites],
		() => Promise.all([users.refresh(), invites.refresh()])
	);
	const online = $derived(new Set(realtime.deployment.presence.map((p) => p.userId)));

	let open = $state(false);
	let email = $state('');
	let role = $state<'admin' | 'member'>('member');
	let siteRoles = $state<Record<string, SiteRole | undefined>>({});
	let busy = $state(false);
	let link = $state<{ url: string; email: string } | null>(null);

	function startInvite() {
		email = '';
		role = 'member';
		siteRoles = {};
		link = null;
		open = true;
	}

	async function invite(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			const chosen = Object.entries(siteRoles)
				.filter((e): e is [string, SiteRole] => !!e[1])
				.map(([siteId, r]) => ({ siteId, role: r }));
			const result = await inviteUser({ email, role, sites: role === 'admin' ? [] : chosen });
			if (result.kind === 'added') {
				toast.success(`${result.name} already had an account and now has access.`);
				open = false;
			} else {
				link = { url: result.url, email };
			}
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

	const relative = (iso: string | null) => {
		if (!iso) return 'Never';
		const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
		if (minutes < 2) return 'Just now';
		if (minutes < 60) return `${minutes} min ago`;
		if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
		return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
	};
	const roleLabel = (r: string) => DEPLOYMENT_ROLES.find((x) => x.value === r)?.label ?? r;

	async function viewAs(userId: string) {
		const response = await fetch('/api/view-as', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ userId })
		});
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as { message?: string };
			toast.error(body.message ?? 'Could not start the preview.');
			return;
		}
		// A full reload so every query and socket runs as the person being previewed.
		location.assign('/');
	}
</script>

<PageHeader title="Users">
	{#snippet actions()}
		<Button size="sm" onclick={startInvite}><Icon name="PlusIcon" />Invite</Button>
	{/snippet}
</PageHeader>

<div class="flex max-w-5xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Everyone with an account</Card.Title>
			<Card.Description>
				Owners and admins see every site. Members see only the sites they are added to; site
				managers add people to their own sites.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if users.error}
				<p class="text-sm text-destructive">{errorMessage(users.error)}</p>
			{:else if !users.ready}
				<div class="flex flex-col gap-3">
					{#each [1, 2, 3, 4] as i (i)}
						<div class="flex items-center gap-3">
							<Skeleton class="size-2 rounded-full" /><Skeleton class="h-4 flex-1" /><Skeleton
								class="h-7 w-28"
							/><Skeleton class="h-4 w-16" />
						</div>
					{/each}
				</div>
			{:else}
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Person</Table.Head><Table.Head>Role</Table.Head><Table.Head>
								Sites
							</Table.Head><Table.Head>Last active</Table.Head><Table.Head></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each users.current as u (u.id)}
							{@const manageable = canManageUser(me, { id: u.id, role: u.role })}
							<Table.Row class={u.disabledAt ? 'opacity-60' : ''}>
								<Table.Cell>
									<div class="flex items-center gap-2">
										<span
											class="size-2 shrink-0 rounded-full {online.has(u.id)
												? 'bg-emerald-500'
												: 'bg-muted'}"
											title={online.has(u.id) ? 'Online now' : 'Offline'}
										></span>
										<div class="flex min-w-0 flex-col">
											<span class="truncate font-medium">
												{u.name}{u.id === me.id ? ' (you)' : ''}
											</span>
											<span class="truncate text-xs text-muted-foreground">{u.email}</span>
										</div>
										{#if u.disabledAt}<Badge variant="outline">Disabled</Badge>{/if}
									</div>
								</Table.Cell>
								<Table.Cell class="w-36">
									{#if manageable}
										<NativeSelect.Root
											size="sm"
											value={u.role}
											onchange={(e: Event) =>
												run(
													() =>
														changeUserRole({
															userId: u.id,
															role: (e.currentTarget as HTMLSelectElement).value as DeploymentRole
														}),
													'Role updated.'
												)}
										>
											{#each DEPLOYMENT_ROLES.filter((r) => assignableDeploymentRoles(me.role).includes(r.value) || r.value === u.role) as r (r.value)}
												<NativeSelect.Option value={r.value}>{r.label}</NativeSelect.Option>
											{/each}
										</NativeSelect.Root>
									{:else}
										<span class="text-sm">{roleLabel(u.role)}</span>
									{/if}
								</Table.Cell>
								<Table.Cell class="text-sm">{u.role === 'member' ? u.sites : 'All'}</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">
									{relative(u.lastSeenAt)}
								</Table.Cell>
								<Table.Cell class="text-end">
									{#if manageable}
										<DropdownMenu.Root>
											<DropdownMenu.Trigger>
												{#snippet child({ props })}
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label="Actions for {u.name}"
														{...props}
													>
														<Icon name="MoreHorizontalIcon" />
													</Button>
												{/snippet}
											</DropdownMenu.Trigger>
											<DropdownMenu.Content align="end" class="w-44">
												{#if !u.disabledAt}
													<DropdownMenu.Item onSelect={() => viewAs(u.id)}>
														<Icon name="EyeIcon" />View as {u.name.split(' ')[0]}
													</DropdownMenu.Item>
												{/if}
												<DropdownMenu.Item
													onSelect={() =>
														run(
															() => setUserDisabled({ userId: u.id, disabled: !u.disabledAt }),
															u.disabledAt
																? `${u.name} can sign in again.`
																: `${u.name} is signed out and cannot sign in.`
														)}
												>
													<Icon name={u.disabledAt ? 'CheckIcon' : 'LockIcon'} />{u.disabledAt
														? 'Re-enable'
														: 'Disable'}
												</DropdownMenu.Item>
												<DropdownMenu.Separator />
												<DropdownMenu.Item
													variant="destructive"
													onSelect={() => {
														if (confirm(`Remove ${u.name}'s account? This cannot be undone.`)) {
															void run(() => removeUser(u.id), `${u.name} was removed.`);
														}
													}}
												>
													<Icon name="Trash2Icon" />Remove account
												</DropdownMenu.Item>
											</DropdownMenu.Content>
										</DropdownMenu.Root>
									{/if}
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
	</Card.Root>

	{#if invites.current?.length}
		<Card.Root>
			<Card.Header><Card.Title>Pending invites</Card.Title></Card.Header>
			<Card.Content class="flex flex-col gap-3">
				{#if link && !open}<InviteLink url={link.url} email={link.email} />{/if}
				<Table.Root>
					<Table.Body>
						{#each invites.current as i (i.id)}
							<Table.Row>
								<Table.Cell class="font-medium">{i.email}</Table.Cell>
								<Table.Cell>
									{roleLabel(i.role)}{i.role === 'member'
										? ` · ${i.siteCount} site${i.siteCount === 1 ? '' : 's'}`
										: ''}
								</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">
									Invited by {i.invitedBy ?? 'someone'}
								</Table.Cell>
								<Table.Cell class="text-end">
									<Button
										variant="ghost"
										size="sm"
										onclick={async () => {
											const r = await run(() => regenerateInvite(i.id));
											if (r) link = { url: r.url, email: i.email };
										}}
									>
										<Icon name="RotateCcwIcon" />New link
									</Button>
									<Button
										variant="ghost"
										size="sm"
										onclick={() => run(() => revokeInvite(i.id), 'Invite revoked.')}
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

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Invite someone</Dialog.Title>
			<Dialog.Description>
				You get a link to send them. If they already have an account, they get the site access
				straight away.
			</Dialog.Description>
		</Dialog.Header>
		{#if link}
			<InviteLink url={link.url} email={link.email} />
			<Dialog.Footer>
				<Button onclick={() => ((open = false), (link = null))}>Done</Button>
			</Dialog.Footer>
		{:else}
			<form onsubmit={invite}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="invite-email">Email</Field.Label>
						<Input id="invite-email" type="email" bind:value={email} required autocomplete="off" />
					</Field.Field>
					<Field.Field>
						<Field.Label for="invite-role">Account type</Field.Label>
						<NativeSelect.Root id="invite-role" bind:value={role}>
							{#each DEPLOYMENT_ROLES.filter((r) => r.value !== 'owner' && assignableDeploymentRoles(me.role).includes(r.value)) as r (r.value)}
								<NativeSelect.Option value={r.value}>{r.label}</NativeSelect.Option>
							{/each}
						</NativeSelect.Root>
						<Field.Description>
							{DEPLOYMENT_ROLES.find((r) => r.value === role)?.description}
						</Field.Description>
					</Field.Field>
					{#if role === 'member'}
						<Field.Set>
							<Field.Legend variant="label">Sites</Field.Legend>
							{#if !sites.ready}
								<Skeleton class="h-8 w-full" />
							{:else}
								{#each sites.current as site (site.id)}
									<div class="flex items-center gap-3">
										<Checkbox
											id="invite-site-{site.id}"
											checked={!!siteRoles[site.id]}
											onCheckedChange={(checked) =>
												(siteRoles[site.id] = checked ? 'editor' : undefined)}
										/>
										<label for="invite-site-{site.id}" class="flex-1 text-sm">{site.name}</label>
										{#if siteRoles[site.id]}
											<div class="w-40">
												<SiteRoleSelect size="sm" bind:value={siteRoles[site.id]!} />
											</div>
										{/if}
									</div>
								{:else}
									<p class="text-sm text-muted-foreground">No sites connected yet.</p>
								{/each}
							{/if}
						</Field.Set>
					{/if}
					<Dialog.Footer>
						<Button type="submit" disabled={busy || !email}>
							{busy ? 'Inviting…' : 'Create invite'}
						</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
