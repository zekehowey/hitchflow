<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { getTheme } from '#lib/theme/theme-state.svelte.js';
	import type { PageProps } from './$types';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { finishInvitePasskey, startInvitePasskey } from '#lib/remote/passkeys.remote.js';

	let canPasskey = $state(false);
	let passkeyBusy = $state(false);
	let passkeyError = $state('');
	onMount(() => {
		canPasskey = browserSupportsWebAuthn();
	});

	async function createWithPasskey() {
		const name = (document.getElementById('name') as HTMLInputElement | null)?.value.trim() ?? '';
		if (!name) {
			passkeyError = 'Enter your name first.';
			return;
		}
		passkeyBusy = true;
		passkeyError = '';
		try {
			const token = page.params.token!;
			const { challengeId, options } = await startInvitePasskey({ token, name });
			const response = await startRegistration({ optionsJSON: options });
			await finishInvitePasskey({ token, challengeId, response });
			location.assign('/');
		} catch (e) {
			if ((e as Error)?.name !== 'NotAllowedError') passkeyError = errorMessage(e);
		} finally {
			passkeyBusy = false;
		}
	}

	let { data, form }: PageProps = $props();
	const theme = getTheme();
	let submitting = $state(false);
	const submit = () => {
		submitting = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			submitting = false;
		};
	};
	const sitesText = (sites: string[]) =>
		sites.length === 0
			? ''
			: sites.length === 1
				? sites[0]
				: `${sites.slice(0, -1).join(', ')} and ${sites.at(-1)}`;
</script>

<Card.Root>
	{#if data.status === 'pending'}
		<Card.Header>
			<Card.Title>You're invited to {theme.brand.productName}</Card.Title>
			<Card.Description>
				{data.inviter ?? 'Someone'} invited
				<strong>{data.email}</strong>{#if data.sites.length}&nbsp;to work on {sitesText(
						data.sites
					)}{/if}.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if data.hasAccount}
				{#if data.signedInAs === data.email}
					<form method="POST" action="?/accept" use:enhance={submit}>
						<Field.Group>
							{#if form?.error}<Field.Error>{form.error}</Field.Error>{/if}
							<Button type="submit" disabled={submitting}>Accept invite</Button>
						</Field.Group>
					</form>
				{:else}
					<Field.Group>
						<p class="text-sm text-muted-foreground">
							You already have an account. Sign in as {data.email} to accept.
						</p>
						<Button href={`/login?redirectTo=${encodeURIComponent(location.pathname)}`}>
							Sign in
						</Button>
					</Field.Group>
				{/if}
			{:else}
				<form method="POST" action="?/create" use:enhance={submit}>
					<Field.Group>
						<Field.Field>
							<Field.Label for="name">Your name</Field.Label>
							<Input id="name" name="name" autocomplete="name" required />
						</Field.Field>
						<Field.Field>
							<Field.Label for="password">Choose a password</Field.Label>
							<Input
								id="password"
								name="password"
								type="password"
								autocomplete="new-password"
								minlength={12}
								required
							/>
							<Field.Description>At least 12 characters.</Field.Description>
						</Field.Field>
						{#if form?.error}<Field.Error>{form.error}</Field.Error>{/if}
						<Button type="submit" disabled={submitting}>
							{submitting ? 'Creating account…' : 'Create account'}
						</Button>
						{#if canPasskey}
							<Field.Separator>or</Field.Separator>
							<Button
								type="button"
								variant="outline"
								disabled={passkeyBusy}
								onclick={createWithPasskey}
							>
								<Icon name="KeyIcon" />{passkeyBusy
									? 'Waiting for your passkey…'
									: 'Use a passkey instead of a password'}
							</Button>
							{#if passkeyError}<Field.Error>{passkeyError}</Field.Error>{/if}
						{/if}
					</Field.Group>
				</form>
			{/if}
		</Card.Content>
	{:else}
		<Card.Header>
			<Card.Title>
				{data.status === 'accepted'
					? 'This invite has already been used'
					: data.status === 'expired'
						? 'This invite has expired'
						: 'This invite is not valid'}
			</Card.Title>
			<Card.Description>Ask the person who invited you for a new link.</Card.Description>
		</Card.Header>
		<Card.Content><Button href="/login" variant="outline">Go to sign in</Button></Card.Content>
	{/if}
</Card.Root>
