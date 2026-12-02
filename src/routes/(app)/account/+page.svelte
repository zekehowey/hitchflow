<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { invalidateAll } from '$app/navigation';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { DEPLOYMENT_ROLES } from '#lib/access.js';
	import { errorMessage } from '#lib/errors.js';
	import { changePassword, getAccount, updateName } from '#lib/remote/account.remote.js';
	import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
	import { onMount } from 'svelte';
	import Icon from '#lib/components/icon.svelte';
	import {
		deletePasskey,
		finishPasskeyRegistration,
		listPasskeys,
		renamePasskey,
		startPasskeyRegistration
	} from '#lib/remote/passkeys.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	const passkeys = listPasskeys();
	let canPasskey = $state(false);
	let addingPasskey = $state(false);
	onMount(() => {
		canPasskey = browserSupportsWebAuthn();
	});
	async function addPasskey() {
		addingPasskey = true;
		try {
			const { challengeId, options } = await startPasskeyRegistration();
			const response = await startRegistration({ optionsJSON: options });
			const { name } = await finishPasskeyRegistration({ challengeId, response });
			toast.success(`Passkey added (${name}).`);
		} catch (e) {
			if ((e as Error)?.name !== 'NotAllowedError') toast.error(errorMessage(e));
		} finally {
			addingPasskey = false;
		}
	}

	const account = getAccount();
	let name = $state('');
	$effect(() => {
		if (account.current && !name) name = account.current.name;
	});
	let current = $state('');
	let next = $state('');
	let savingName = $state(false);
	let savingPassword = $state(false);

	async function saveName(event: SubmitEvent) {
		event.preventDefault();
		savingName = true;
		try {
			await updateName(name);
			await invalidateAll();
			toast.success('Name updated.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			savingName = false;
		}
	}

	async function savePassword(event: SubmitEvent) {
		event.preventDefault();
		savingPassword = true;
		try {
			await changePassword({ current, next });
			current = next = '';
			toast.success('Password changed. Your other sessions were signed out.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			savingPassword = false;
		}
	}
</script>

<PageHeader title="Account">
	{#snippet actions()}
		<Button size="sm" variant="outline" href="/account/api-tokens">
			<Icon name="KeyIcon" />API tokens
		</Button>
		<Button size="sm" variant="outline" href="/account/notifications">
			<Icon name="BellIcon" />Notifications
		</Button>
	{/snippet}
</PageHeader>
<div class="flex max-w-xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Profile</Card.Title>
			{#if account.ready}
				<Card.Description>
					{account.current.email} · {DEPLOYMENT_ROLES.find((r) => r.value === account.current.role)
						?.label}
				</Card.Description>
			{:else}
				<Skeleton class="h-4 w-48" />
			{/if}
		</Card.Header>
		<Card.Content>
			<form onsubmit={saveName}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="name">Name</Field.Label>
						{#if account.ready}<Input
								id="name"
								bind:value={name}
								maxlength={100}
								required
							/>{:else}<Skeleton class="h-8 w-full" />{/if}
					</Field.Field>
					<div><Button type="submit" disabled={savingName || !account.ready}>Save</Button></div>
				</Field.Group>
			</form>
		</Card.Content>
	</Card.Root>
	<Card.Root>
		<Card.Header>
			<Card.Title>Passkeys</Card.Title>
			<Card.Description>
				Sign in with your fingerprint, face or device PIN instead of a password.
			</Card.Description>
			{#if canPasskey}
				<Card.Action>
					<Button size="sm" variant="outline" disabled={addingPasskey} onclick={addPasskey}>
						<Icon name="PlusIcon" />Add a passkey
					</Button>
				</Card.Action>
			{/if}
		</Card.Header>
		<Card.Content class="flex flex-col gap-3">
			{#if !passkeys.current}
				<Skeleton class="h-9 w-full" />
			{:else}
				{#each passkeys.current.passkeys as key (key.id)}
					<div class="flex flex-wrap items-center gap-3">
						<Icon name="KeyIcon" class="size-4 text-muted-foreground" />
						<input
							class="min-w-0 flex-1 rounded bg-transparent text-sm font-medium outline-none focus:ring-2 focus:ring-ring"
							value={key.name}
							aria-label="Passkey name"
							onchange={(e) =>
								renamePasskey({ id: key.id, name: e.currentTarget.value }).catch((err) =>
									toast.error(errorMessage(err))
								)}
						/>
						<span class="text-xs text-muted-foreground" title={formatDateTime(key.lastUsedAt)}>
							{key.lastUsedAt ? `Used ${timeAgo(key.lastUsedAt, clock.now)}` : 'Not used yet'}
						</span>
						<Button
							size="icon-sm"
							variant="ghost"
							aria-label="Remove {key.name}"
							onclick={() => {
								if (confirm(`Remove the passkey “${key.name}”?`)) {
									deletePasskey(key.id)
										.then(() => toast.success('Passkey removed.'))
										.catch((err) => toast.error(errorMessage(err)));
								}
							}}
						>
							<Icon name="Trash2Icon" />
						</Button>
					</div>
				{:else}
					<p class="text-sm text-muted-foreground">
						{canPasskey ? 'No passkeys yet.' : "This browser doesn't support passkeys."}
					</p>
				{/each}
			{/if}
		</Card.Content>
	</Card.Root>
	<Card.Root>
		<Card.Header>
			<Card.Title>
				{passkeys.current?.hasPassword === false ? 'Set a password' : 'Password'}
			</Card.Title>
			<Card.Description>Changing it signs you out everywhere else.</Card.Description>
		</Card.Header>
		<Card.Content>
			<form onsubmit={savePassword}>
				<Field.Group>
					{#if passkeys.current?.hasPassword !== false}
						<Field.Field>
							<Field.Label for="current">Current password</Field.Label>
							<Input
								id="current"
								type="password"
								autocomplete="current-password"
								bind:value={current}
								required
							/>
						</Field.Field>
					{/if}
					<Field.Field>
						<Field.Label for="next">New password</Field.Label>
						<Input
							id="next"
							type="password"
							autocomplete="new-password"
							minlength={12}
							bind:value={next}
							required
						/>
						<Field.Description>At least 12 characters.</Field.Description>
					</Field.Field>
					<div><Button type="submit" disabled={savingPassword}>Change password</Button></div>
				</Field.Group>
			</form>
		</Card.Content>
	</Card.Root>
</div>
