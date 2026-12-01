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

<PageHeader title="Account" />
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
			<Card.Title>Password</Card.Title>
			<Card.Description>Changing it signs you out everywhere else.</Card.Description>
		</Card.Header>
		<Card.Content>
			<form onsubmit={savePassword}>
				<Field.Group>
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
