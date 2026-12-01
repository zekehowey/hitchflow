<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let submitting = $state(false);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Set up this deployment</Card.Title>
		<Card.Description>
			Create the owner account. You can invite clients and teammates afterwards.
		</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if !data.migrated}
			<Alert.Root variant="destructive">
				<Alert.Title>The database has not been set up yet</Alert.Title>
				<Alert.Description>
					Run <code>pnpm db:migrate:remote</code> (or <code>pnpm db:migrate</code> locally), then reload
					this page.
				</Alert.Description>
			</Alert.Root>
		{:else if !data.secretConfigured}
			<Alert.Root variant="destructive">
				<Alert.Title>APP_SECRET is missing</Alert.Title>
				<Alert.Description>
					Add an <code>APP_SECRET</code> secret of at least 16 characters to this Worker in the Cloudflare
					dashboard, then reload this page.
				</Alert.Description>
			</Alert.Root>
		{:else}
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
						<Field.Label for="setupKey">Setup key</Field.Label>
						<Input id="setupKey" name="setupKey" type="password" autocomplete="off" required />
						<Field.Description>
							The APP_SECRET value you entered when you deployed.
						</Field.Description>
					</Field.Field>
					<Field.Field>
						<Field.Label for="name">Your name</Field.Label>
						<Input id="name" name="name" autocomplete="name" value={form?.name ?? ''} required />
					</Field.Field>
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
							autocomplete="new-password"
							minlength={12}
							required
						/>
						<Field.Description>At least 12 characters.</Field.Description>
					</Field.Field>
					{#if form?.error}
						<Field.Error>{form.error}</Field.Error>
					{/if}
					<Button type="submit" disabled={submitting}>
						{submitting ? 'Creating account…' : 'Create owner account'}
					</Button>
				</Field.Group>
			</form>
		{/if}
	</Card.Content>
</Card.Root>
