<!--
	Who has access to the site in Webflow, with their Webflow role. With the right to, people can
	give a workspace member access, change someone's role or remove their access. A change someone
	made meanwhile (here or in Webflow) is shown instead of being overwritten.
-->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { Held } from '#lib/held.svelte.js';
	import {
		changeWebflowRole,
		grantWebflowAccess,
		removeWebflowAccess,
		webflowMembers,
		workspaceMembers
	} from '#lib/remote/webflow-team.remote.js';
	import {
		EMAIL,
		GRANTABLE_ROLES,
		SITE_ROLE_INFO,
		WORKSPACE_ROLE_LABELS,
		memberName,
		siteRoleLabel,
		type GrantableRole,
		type SiteMember,
		type SiteRole
	} from '#lib/webflow-team.js';

	let {
		siteId,
		canEdit,
		pickFromWorkspace
	}: {
		siteId: string;
		canEdit: boolean;
		/** The token can list the workspace's members, to choose from. */
		pickFromWorkspace: boolean;
	} = $props();

	const listQ = $derived(webflowMembers(siteId));
	const list = new Held(
		() => listQ,
		() => siteId
	);
	const all = $derived(list.data ?? []);
	let search = $state('');
	const shown = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return q
			? all.filter(
					(m) =>
						memberName(m).toLowerCase().includes(q) ||
						(m.email ?? '').toLowerCase().includes(q) ||
						siteRoleLabel(m.roles.site).toLowerCase().includes(q)
				)
			: all;
	});

	/** Custom roles seen on members, as choices: Webflow's API can't list the workspace's roles. */
	const customRoles = $derived(
		all
			.filter((m) => m.roles.site === 'custom' && m.roles.siteRoleId)
			.map((m) => ({ id: m.roles.siteRoleId!, holder: memberName(m) }))
			.filter((r, i, rs) => rs.findIndex((x) => x.id === r.id) === i)
	);
	/** A select value: a role, or "custom:<id>". */
	const roleValue = (r: { site: string; siteRoleId?: string | null }) =>
		r.site === 'custom' ? `custom:${r.siteRoleId ?? ''}` : r.site;
	function parseRole(value: string): { siteRole: GrantableRole; siteRoleId: string | null } {
		if (value.startsWith('custom:')) return { siteRole: 'custom', siteRoleId: value.slice(7) };
		return { siteRole: value as GrantableRole, siteRoleId: null };
	}
	const roleText = (m: Pick<SiteMember, 'roles'>) => {
		if (m.roles.site !== 'custom') return siteRoleLabel(m.roles.site);
		const n = customRoles.findIndex((r) => r.id === m.roles.siteRoleId);
		return customRoles.length > 1 && n >= 0 ? `Custom role ${n + 1}` : 'Custom role';
	};
	const describe = (value: string) =>
		value.startsWith('custom:')
			? SITE_ROLE_INFO.custom.description
			: (SITE_ROLE_INFO[value as SiteRole]?.description ?? '');

	// ------------------------------------------------------------------ give access
	const workspaceQ = $derived(canEdit && pickFromWorkspace ? workspaceMembers(siteId) : null);
	const candidates = $derived(
		(workspaceQ?.current ?? []).filter(
			(w) => w.email && !all.some((m) => m.id === w.id || m.email === w.email)
		)
	);
	let granting = $state(false);
	let grantEmail = $state('');
	let grantRole = $state<string>('content_editor');
	let grantBusy = $state(false);
	let grantError = $state('');
	let grantTouched = $state(false);
	const emailIssue = $derived(
		grantTouched && !EMAIL.test(grantEmail.trim()) ? 'Enter their email address.' : null
	);

	function openGrant() {
		grantEmail = '';
		grantRole = 'content_editor';
		grantError = '';
		grantTouched = false;
		granting = true;
	}

	async function grant(event: SubmitEvent) {
		event.preventDefault();
		grantTouched = true;
		if (!EMAIL.test(grantEmail.trim())) return;
		grantBusy = true;
		grantError = '';
		try {
			const res = await grantWebflowAccess({
				siteId,
				email: grantEmail.trim(),
				...parseRole(grantRole)
			});
			if (res.exists) {
				granting = false;
				toast.info(`${memberName(res.exists)} already has access, as ${roleText(res.exists)}.`);
				openChange(res.exists);
				return;
			}
			granting = false;
			toast.success(
				`Gave ${res.member ? memberName(res.member) : grantEmail.trim()} access in Webflow.`
			);
		} catch (e) {
			grantError = errorMessage(e);
		} finally {
			grantBusy = false;
		}
	}

	// ------------------------------------------------------------------ change role
	let changing = $state<SiteMember | null>(null);
	let changeRole = $state('');
	let changeBusy = $state(false);
	let changeError = $state('');
	let conflict = $state<SiteMember | null>(null);

	function openChange(m: SiteMember) {
		changing = m;
		changeRole = roleValue(m.roles);
		changeError = '';
		conflict = null;
	}

	async function saveRole(force = false) {
		if (!changing) return;
		changeBusy = true;
		changeError = '';
		try {
			const res = await changeWebflowRole({
				siteId,
				memberId: changing.id,
				email: changing.email,
				...parseRole(changeRole),
				base: { site: changing.roles.site, siteRoleId: changing.roles.siteRoleId ?? null },
				force
			});
			if (res.gone) {
				toast.error(`${memberName(changing)} no longer has access to this site.`);
				changing = null;
			} else if (res.conflict) conflict = res.conflict;
			else {
				toast.success(`${memberName(changing)} is now ${roleText(res.saved)}.`);
				changing = null;
			}
		} catch (e) {
			changeError = errorMessage(e);
		} finally {
			changeBusy = false;
		}
	}

	function useTheirs() {
		if (!conflict) return;
		changing = conflict;
		changeRole = roleValue(conflict.roles);
		conflict = null;
	}

	// ------------------------------------------------------------------ remove
	let removing = $state<string | null>(null);
	async function remove(m: SiteMember, force = false) {
		if (
			!force &&
			!confirm(
				`Remove ${memberName(m)}'s access to this site in Webflow? They stay in the workspace.`
			)
		)
			return;
		removing = m.id;
		try {
			const res = await removeWebflowAccess({
				siteId,
				memberId: m.id,
				email: m.email,
				base: { site: m.roles.site, siteRoleId: m.roles.siteRoleId ?? null },
				force
			});
			if (res.gone) toast.info(`${memberName(m)} had no access any more.`);
			else if (res.conflict) {
				if (
					confirm(
						`Someone changed ${memberName(m)}'s role to ${roleText(res.conflict)} meanwhile. Remove their access anyway?`
					)
				) {
					await remove(res.conflict, true);
				}
				return;
			} else toast.success(`Removed ${memberName(m)}'s access in Webflow.`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			removing = null;
		}
	}

	const ownerNote = 'The workspace owner has access to every site.';
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Members in Webflow</Card.Title>
		<Card.Description>
			Who can work on this site in Webflow, and their role there. Access in Webflow is separate from
			People here.
		</Card.Description>
		{#if canEdit}
			<Card.Action>
				<Button size="sm" onclick={openGrant}><Icon name="PlusIcon" />Give access</Button>
			</Card.Action>
		{/if}
	</Card.Header>
	<Card.Content class="grid gap-4">
		{#if list.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(list.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void listQ.refresh()}>Try again</Button>
			</div>
		{:else if !list.data}
			<div class="grid gap-3">
				{#each [1, 2, 3, 4] as i (i)}<Skeleton class="h-10 w-full" />{/each}
			</div>
		{:else}
			<div class="flex flex-wrap items-end gap-3">
				<Field.Field class="max-w-sm flex-1">
					<Field.Label for="member-search">Search</Field.Label>
					<Input
						id="member-search"
						type="search"
						placeholder="Name, email or role"
						bind:value={search}
					/>
				</Field.Field>
				<span class="pb-2 text-sm text-muted-foreground" role="status">
					{search.trim() ? `${shown.length} of ${all.length}` : all.length}
					{all.length === 1 ? 'member' : 'members'}
				</span>
			</div>
			{#if shown.length}
				<div
					class="overflow-x-auto rounded-lg border transition-opacity"
					class:opacity-60={list.stale}
				>
					<Table.Root>
						<Table.Header>
							<Table.Row>
								<Table.Head>Member</Table.Head>
								<Table.Head>Role on this site</Table.Head>
								<Table.Head class="hidden md:table-cell">In the workspace</Table.Head>
								{#if canEdit}<Table.Head class="w-20">
										<span class="sr-only">Actions</span>
									</Table.Head>{/if}
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each shown as m (m.id)}
								{@const owner = m.roles.workspace === 'owner'}
								<Table.Row>
									<Table.Cell class="max-w-64">
										<div class="truncate font-medium" title={memberName(m)}>{memberName(m)}</div>
										{#if m.email && memberName(m) !== m.email}
											<div class="truncate text-xs text-muted-foreground" title={m.email}>
												{m.email}
											</div>
										{/if}
									</Table.Cell>
									<Table.Cell>
										<Badge
											variant={m.roles.site === 'site_manager' ? 'default' : 'secondary'}
											title={SITE_ROLE_INFO[m.roles.site as SiteRole]?.description}
										>
											{roleText(m)}
										</Badge>
										<div class="mt-1 text-xs text-muted-foreground md:hidden">
											{WORKSPACE_ROLE_LABELS[m.roles.workspace] ?? m.roles.workspace}
										</div>
									</Table.Cell>
									<Table.Cell class="hidden text-sm text-muted-foreground md:table-cell">
										{WORKSPACE_ROLE_LABELS[m.roles.workspace] ?? m.roles.workspace}
									</Table.Cell>
									{#if canEdit}
										<Table.Cell class="text-end whitespace-nowrap">
											<Button
												size="icon-sm"
												variant="ghost"
												aria-label="Change {memberName(m)}'s role"
												title={owner ? ownerNote : undefined}
												disabled={owner}
												onclick={() => openChange(m)}
											>
												<Icon name="PencilIcon" />
											</Button>
											<Button
												size="icon-sm"
												variant="ghost"
												aria-label="Remove {memberName(m)}'s access"
												title={owner ? ownerNote : undefined}
												disabled={owner || removing === m.id}
												onclick={() => void remove(m)}
											>
												{#if removing === m.id}<Spinner />{:else}<Icon name="Trash2Icon" />{/if}
											</Button>
										</Table.Cell>
									{/if}
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</div>
			{:else}
				<p class="text-sm text-muted-foreground">
					{all.length
						? `No one matches “${search.trim()}”.`
						: 'No one has access to this site in Webflow.'}
				</p>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>

{#snippet roleOptions()}
	{#each GRANTABLE_ROLES.filter((r) => r !== 'custom') as r (r)}
		<NativeSelect.Option value={r}>{SITE_ROLE_INFO[r].label}</NativeSelect.Option>
	{/each}
	{#if customRoles.length}
		<NativeSelect.OptGroup label="Custom roles">
			{#each customRoles as c, i (c.id)}
				<NativeSelect.Option value="custom:{c.id}">
					{customRoles.length > 1 ? `Custom role ${i + 1}` : 'Custom role'} ({c.holder}’s)
				</NativeSelect.Option>
			{/each}
		</NativeSelect.OptGroup>
	{/if}
{/snippet}

<Dialog.Root bind:open={granting}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Give access in Webflow</Dialog.Title>
			<Dialog.Description>
				For someone already in the site's Webflow workspace. Invite new people to the workspace in
				Webflow.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={grant} novalidate>
			<Field.Group>
				<Field.Field data-invalid={emailIssue ? true : undefined}>
					<Field.Label for="grant-email">Email</Field.Label>
					<Input
						id="grant-email"
						type="email"
						autocomplete="off"
						list={candidates.length ? 'grant-candidates' : undefined}
						bind:value={grantEmail}
						aria-invalid={emailIssue ? true : undefined}
					/>
					{#if candidates.length}
						<datalist id="grant-candidates">
							{#each candidates as c (c.id)}
								<option value={c.email}>{c.name}</option>
							{/each}
						</datalist>
						<Field.Description>
							{candidates.length} workspace {candidates.length === 1
								? 'member has'
								: 'members have'} no access yet.
						</Field.Description>
					{/if}
					{#if emailIssue}<Field.Error>{emailIssue}</Field.Error>{/if}
				</Field.Field>
				<Field.Field>
					<Field.Label for="grant-role">Role</Field.Label>
					<NativeSelect.Root id="grant-role" bind:value={grantRole}>
						{@render roleOptions()}
					</NativeSelect.Root>
					<Field.Description>{describe(grantRole)}</Field.Description>
				</Field.Field>
				{#if grantError}<p class="text-sm text-destructive" role="alert">{grantError}</p>{/if}
				<Dialog.Footer>
					<Button type="submit" disabled={grantBusy}>
						{#if grantBusy}<Spinner />{/if}
						Give access
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root
	open={changing !== null}
	onOpenChange={(o: boolean) => {
		if (!o) changing = null;
	}}
>
	<Dialog.Content class="sm:max-w-md">
		{#if changing}
			<Dialog.Header>
				<Dialog.Title>Change {memberName(changing)}'s role</Dialog.Title>
				<Dialog.Description>
					Their role on this site in Webflow. Their role in the workspace stays as it is.
				</Dialog.Description>
			</Dialog.Header>
			<form
				onsubmit={(e) => {
					e.preventDefault();
					void saveRole();
				}}
			>
				<Field.Group>
					{#if conflict}
						<div
							class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5"
							role="alert"
						>
							<p class="text-sm">
								Someone changed {memberName(conflict)}'s role to {roleText(conflict)} while you were looking.
							</p>
							<div class="flex gap-2">
								<Button size="sm" variant="outline" type="button" onclick={useTheirs}>
									Use theirs
								</Button>
								<Button
									size="sm"
									variant="outline"
									type="button"
									disabled={changeBusy}
									onclick={() => void saveRole(true)}
								>
									Keep mine
								</Button>
							</div>
						</div>
					{/if}
					<Field.Field>
						<Field.Label for="change-role">Role</Field.Label>
						<NativeSelect.Root id="change-role" bind:value={changeRole}>
							{@render roleOptions()}
						</NativeSelect.Root>
						<Field.Description>{describe(changeRole)}</Field.Description>
					</Field.Field>
					{#if changeError}<p class="text-sm text-destructive" role="alert">{changeError}</p>{/if}
					<Dialog.Footer>
						<Button type="submit" disabled={changeBusy || changeRole === roleValue(changing.roles)}>
							{#if changeBusy}<Spinner />{/if}
							Save
						</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
