<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { finishPasskeyLogin, startPasskeyLogin } from '#lib/remote/passkeys.remote.js';

	let { form }: PageProps = $props();
	let submitting = $state(false);
	let passkeyBusy = $state(false);
	let passkeyError = $state('');
	let canPasskey = $state(false);

	onMount(() => {
		canPasskey = browserSupportsWebAuthn();
	});

	async function signInWithPasskey() {
		passkeyBusy = true;
		passkeyError = '';
		try {
			const { challengeId, options } = await startPasskeyLogin();
			const response = await startAuthentication({ optionsJSON: options });
			await finishPasskeyLogin({ challengeId, response });
			// Only back into this app: "/\evil.example" and the like resolve to another site.
			const target = new URL(page.url.searchParams.get('redirectTo') ?? '/', location.origin);
			location.assign(
				target.origin === location.origin ? target.pathname + target.search + target.hash : '/'
			);
		} catch (e) {
			// Cancelling the browser's prompt is not an error worth showing.
			if ((e as Error)?.name !== 'NotAllowedError') passkeyError = errorMessage(e);
		} finally {
			passkeyBusy = false;
		}
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Sign in</Card.Title>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			use:enhance={() => {
				submitting = true;
				return async ({ update }) => {
					await update({ reset: false });
					submitting = false;
				};
			}}
		>
			<Field.Group>
				<Field.Field>
					<Field.Label for="email">Email</Field.Label>
					<Input
						id="email"
						name="email"
						type="email"
						autocomplete="email"
						value={form?.email ?? ''}
						required
					/>
				</Field.Field>
				<Field.Field>
					<Field.Label for="password">Password</Field.Label>
					<Input
						id="password"
						name="password"
						type="password"
						autocomplete="current-password"
						required
					/>
				</Field.Field>
				{#if form?.error}
					<Field.Error>{form.error}</Field.Error>
				{/if}
				<Button type="submit" disabled={submitting}>
					{submitting ? 'Signing in…' : 'Sign in'}
				</Button>
			</Field.Group>
		</form>
		{#if canPasskey}
			<Field.Separator class="my-4">or</Field.Separator>
			<Button
				type="button"
				variant="outline"
				class="w-full"
				disabled={passkeyBusy}
				onclick={signInWithPasskey}
			>
				<Icon name="KeyIcon" />{passkeyBusy
					? 'Waiting for your passkey…'
					: 'Sign in with a passkey'}
			</Button>
			{#if passkeyError}<p class="mt-2 text-sm text-destructive" role="alert">
					{passkeyError}
				</p>{/if}
		{/if}
	</Card.Content>
</Card.Root>
