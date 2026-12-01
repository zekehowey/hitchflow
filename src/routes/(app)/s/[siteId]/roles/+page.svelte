<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { createRole, listRoles } from '#lib/remote/roles.remote.js';
	import { PRESETS, type Preset } from '#lib/permissions/policy.js';

	const siteId = $derived(page.params.siteId!);
	const roles = $derived(listRoles(siteId));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.roles(siteId)],
		() => roles.refresh()
	);

	let open = $state(false);
	let name = $state('');
	let start = $state<string>('editor');
	let busy = $state(false);

	function startFrom(value: string) {
		start = value;
		open = true;
	}

	async function create(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			const copyOf = start.startsWith('custom:') ? start.slice('custom:'.length) : undefined;
			const base = (copyOf ? 'editor' : start) as Preset;
			const { id } = await createRole({ siteId, name, base, copyOf });
			open = false;
			name = '';
			await goto(`/s/${siteId}/roles/${id}`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<PageHeader
	title="Roles"
	description="What each person can see and do on this site. Start from a preset and adjust it down to single collections, fields and items."
>
	{#snippet actions()}
		<Button size="sm" onclick={() => startFrom('editor')}><Icon name="PlusIcon" />New role</Button>
	{/snippet}
</PageHeader>
<div class="flex flex-col gap-6 p-4 md:p-6">
	{#if roles.error}
		<p class="text-sm text-destructive">{errorMessage(roles.error)}</p>
	{:else}
		<section class="grid gap-3">
			<h2 class="text-sm font-medium">This site's roles</h2>
			{#if !roles.current}
				<Skeleton class="h-20 w-full" />
			{:else if roles.current.custom.length === 0}
				<p class="text-sm text-muted-foreground">
					None yet. Make one when a preset doesn't fit, for example an editor who may not change
					slugs, or a client who only sees their own case studies.
				</p>
			{:else}
				<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
					{#each roles.current.custom as r (r.id)}
						<a href="/s/{siteId}/roles/{r.id}" class="group rounded-xl">
							<Card.Root class="h-full transition-colors group-hover:bg-muted/50">
								<Card.Header>
									<Card.Title>{r.name}</Card.Title>
									<Card.Description class="line-clamp-2">{r.description ?? ''}</Card.Description>
									<Card.Action>
										<Badge variant="outline">
											{r.people + r.groups}
											{r.people + r.groups === 1 ? 'holder' : 'holders'}
										</Badge>
									</Card.Action>
								</Card.Header>
							</Card.Root>
						</a>
					{/each}
				</div>
			{/if}
		</section>
		<section class="grid gap-3">
			<h2 class="text-sm font-medium">Presets</h2>
			<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
				{#each roles.current?.presets ?? [] as p (p.key)}
					<Card.Root>
						<Card.Header>
							<Card.Title>{p.label}</Card.Title>
							<Card.Description>{p.description}</Card.Description>
							<Card.Action>
								<Button variant="ghost" size="sm" onclick={() => startFrom(p.key)}>
									<Icon name="CopyIcon" />Customize
								</Button>
							</Card.Action>
						</Card.Header>
					</Card.Root>
				{/each}
			</div>
		</section>
	{/if}
</div>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>New role</Dialog.Title>
			<Dialog.Description>It starts as a copy; adjust it on the next screen.</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={create}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="role-name">Name</Field.Label>
					<Input id="role-name" bind:value={name} placeholder="e.g. Client editor" required />
				</Field.Field>
				<Field.Field>
					<Field.Label for="role-start">Start from</Field.Label>
					<NativeSelect.Root id="role-start" bind:value={start}>
						<NativeSelect.OptGroup label="Presets">
							{#each PRESETS as p (p)}
								<NativeSelect.Option value={p}>
									{roles.current?.presets.find((x) => x.key === p)?.label ?? p}
								</NativeSelect.Option>
							{/each}
						</NativeSelect.OptGroup>
						{#if roles.current?.custom.length}
							<NativeSelect.OptGroup label="This site's roles">
								{#each roles.current.custom as r (r.id)}
									<NativeSelect.Option value="custom:{r.id}">{r.name}</NativeSelect.Option>
								{/each}
							</NativeSelect.OptGroup>
						{/if}
					</NativeSelect.Root>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={busy || !name.trim()}>Create</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
