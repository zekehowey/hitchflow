<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import type { SubmitFunction } from '$app/forms';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let busy = $state(false);
	let region = $state('us');

	const inspection = $derived(form && 'inspection' in form ? form.inspection : null);
	const granted = $derived(new Set(inspection?.scopes ?? []));

	const submit: SubmitFunction = () => {
		busy = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			busy = false;
			if (result.type === 'success' && result.data?.connected)
				toast.success(`Connected ${result.data.connected} site(s).`);
			if (result.type === 'success' && result.data?.disconnected)
				toast.success(`Disconnected ${result.data.disconnected}.`);
		};
	};
</script>

<PageHeader title="Sites" />
<div class="flex max-w-4xl flex-col gap-6 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Connect a Webflow site</Card.Title>
			<Card.Description>
				In Webflow, open the site's settings, go to <strong>
					Apps &amp; integrations → API access
				</strong>, and generate a token with the scopes below. The token is encrypted before it is
				stored and is never shown to clients.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			<form method="POST" action="?/inspect" use:enhance={submit}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="token">Site API token</Field.Label>
						<Input
							id="token"
							name="token"
							type="password"
							autocomplete="off"
							spellcheck={false}
							required
						/>
					</Field.Field>
					<Field.Set>
						<Field.Legend variant="label">Region</Field.Legend>
						<RadioGroup.Root name="region" bind:value={region} class="flex gap-4">
							<Field.Field orientation="horizontal">
								<RadioGroup.Item value="us" id="region-us" /><Field.Label
									for="region-us"
									class="font-normal"
								>
									US (webflow.com)
								</Field.Label>
							</Field.Field>
							<Field.Field orientation="horizontal">
								<RadioGroup.Item value="eu" id="region-eu" /><Field.Label
									for="region-eu"
									class="font-normal"
								>
									EU (eu.webflow.com)
								</Field.Label>
							</Field.Field>
						</RadioGroup.Root>
					</Field.Set>

					{#if inspection}
						<Field.Set>
							<Field.Legend variant="label">Sites this token can reach</Field.Legend>
							{#each inspection.sites as site (site.id)}
								<Field.Field orientation="horizontal">
									<Checkbox id="site-{site.id}" name="siteId" value={site.id} checked />
									<Field.Label for="site-{site.id}" class="font-normal">
										{site.displayName}
									</Field.Label>
								</Field.Field>
							{:else}
								<p class="text-sm text-muted-foreground">
									This token does not grant access to any site.
								</p>
							{/each}
						</Field.Set>
					{/if}

					{#if form && 'error' in form && form.error}<Field.Error>{form.error}</Field.Error>{/if}

					<div class="flex gap-2">
						<Button type="submit" variant={inspection ? 'outline' : 'default'} disabled={busy}>
							<Icon name="SearchIcon" />Check token
						</Button>
						{#if inspection?.sites.length}
							<Button type="submit" formaction="?/connect" disabled={busy}>
								<Icon name="LinkIcon" />Connect selected
							</Button>
						{/if}
					</div>
				</Field.Group>
			</form>
		</Card.Content>
		<Card.Footer class="flex-col items-start gap-2">
			<p class="text-sm font-medium">
				Scopes{inspection ? ' granted by this token' : ' to tick when generating the token'}
			</p>
			<ul class="grid w-full gap-1.5 text-sm sm:grid-cols-2">
				{#each data.scopeGroups as group (group.scope)}
					<li class="flex items-start gap-2">
						{#if inspection}
							<Icon
								name={granted.has(group.scope) ? 'CheckIcon' : 'XIcon'}
								class={granted.has(group.scope)
									? 'mt-0.5 size-4 text-primary'
									: 'mt-0.5 size-4 text-muted-foreground'}
							/>
						{:else}
							<Icon name="KeyIcon" class="mt-0.5 size-4 text-muted-foreground" />
						{/if}
						<span>
							<code class="text-xs">{group.scope}</code>
							<span class="text-muted-foreground">{group.unlocks}</span>
						</span>
					</li>
				{/each}
			</ul>
		</Card.Footer>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>Connected sites</Card.Title>
		</Card.Header>
		<Card.Content>
			{#if data.connected.length}
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Site</Table.Head><Table.Head>Region</Table.Head><Table.Head>
								Scopes
							</Table.Head><Table.Head></Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.connected as site (site.id)}
							<Table.Row>
								<Table.Cell>
									<a class="font-medium hover:underline" href="/s/{site.id}">{site.name}</a>
								</Table.Cell>
								<Table.Cell>
									<Badge variant="secondary">{site.region.toUpperCase()}</Badge>
								</Table.Cell>
								<Table.Cell class="text-xs text-muted-foreground">
									{site.scopes.length} scopes
								</Table.Cell>
								<Table.Cell class="text-end">
									<form method="POST" action="?/disconnect" use:enhance={submit}>
										<input type="hidden" name="id" value={site.id} />
										<Button type="submit" variant="ghost" size="sm" disabled={busy}>
											<Icon name="Trash2Icon" />Disconnect
										</Button>
									</form>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{:else}
				<p class="text-sm text-muted-foreground">No sites connected yet.</p>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
