<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { cancelJob, getPublishing, publishSite } from '#lib/remote/publishing.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	const siteId = $derived(page.params.siteId!);
	const publishing = $derived(getPublishing(siteId));
	const data = $derived(publishing.current);
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.publishing(siteId), topics.cms(siteId)],
		() => publishing.refresh()
	);

	let chosen = $state<string[]>([]);
	let staging = $state(true);
	let when = $state('');
	let scheduling = $state(false);
	let busy = $state(false);

	async function go() {
		busy = true;
		try {
			await publishSite({
				siteId,
				domainIds: chosen,
				subdomain: staging,
				at: scheduling && when ? new Date(when).toISOString() : null
			});
			toast.success(scheduling ? 'Scheduled.' : 'Publishing. This page updates as it goes.');
			scheduling = false;
			when = '';
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	const STATUS: Record<
		string,
		{ label: string; variant: 'secondary' | 'outline' | 'destructive' | 'default' }
	> = {
		scheduled: { label: 'Scheduled', variant: 'outline' },
		queued: { label: 'Waiting', variant: 'outline' },
		publishing: { label: 'Publishing', variant: 'secondary' },
		done: { label: 'Published', variant: 'secondary' },
		failed: { label: 'Failed', variant: 'destructive' },
		cancelled: { label: 'Cancelled', variant: 'outline' }
	};
	const queuedTotal = $derived((data?.queued ?? []).reduce((n, q) => n + q.n, 0));
</script>

<PageHeader
	title="Publish"
	description="Put the site live on its domains, now or at a set time. Webflow allows one site publish a minute; Hitchflow waits its turn."
/>
<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if publishing.error}
		<p class="text-sm text-destructive">{errorMessage(publishing.error)}</p>
	{:else if !data}
		<Skeleton class="h-48 w-full" /><Skeleton class="h-40 w-full" />
	{:else}
		{#if data.can.site}
			<Card.Root>
				<Card.Header>
					<Card.Title>Publish {data.site.name}</Card.Title>
					<Card.Description>
						{#if queuedTotal}
							Goes live: {queuedTotal}
							{queuedTotal === 1 ? 'item' : 'items'} queued for the next publish ({data.queued
								.map((q) => `${q.n} in ${q.collection}`)
								.join(', ')}), plus every change made in the Webflow Designer. Drafts stay drafts.
						{:else}
							No CMS items are waiting. Changes made in the Webflow Designer go live too.
						{/if}
					</Card.Description>
				</Card.Header>
				<Card.Content class="grid gap-4">
					<fieldset class="grid gap-2">
						<legend class="mb-1 text-sm font-medium">Where</legend>
						<div class="flex items-center gap-2">
							<Checkbox id="staging" bind:checked={staging} />
							<Label for="staging" class="font-normal">
								{data.site.staging} <span class="text-muted-foreground">(staging)</span>
							</Label>
						</div>
						{#each data.domains as d (d.id)}
							<div class="flex items-center gap-2">
								<Checkbox
									id="domain-{d.id}"
									checked={chosen.includes(d.id)}
									onCheckedChange={(c) =>
										(chosen = c ? [...chosen, d.id] : chosen.filter((x) => x !== d.id))}
								/>
								<Label for="domain-{d.id}" class="font-normal">
									{d.url}
									{#if d.lastPublished}<span class="text-xs text-muted-foreground">
											· published {timeAgo(d.lastPublished, clock.now)}
										</span>{/if}
								</Label>
							</div>
						{/each}
						{#if data.can.domains === 'staging'}
							<p class="text-xs text-muted-foreground">
								Your role publishes to the staging address only.
							</p>
						{/if}
					</fieldset>
					{#if scheduling}
						<div class="grid max-w-xs gap-2">
							<Label for="when">When</Label>
							<Input id="when" type="datetime-local" bind:value={when} />
						</div>
					{/if}
					<div class="flex flex-wrap gap-2">
						{#if scheduling}
							<Button disabled={busy || !when || (!staging && !chosen.length)} onclick={go}>
								{#if busy}<Spinner />{:else}<Icon name="ClockIcon" />{/if}Schedule
							</Button>
							<Button variant="ghost" onclick={() => (scheduling = false)}>Cancel</Button>
						{:else}
							<Button disabled={busy || (!staging && !chosen.length)} onclick={go}>
								{#if busy}<Spinner />{:else}<Icon name="SendIcon" />{/if}Publish now
							</Button>
							<Button variant="outline" onclick={() => (scheduling = true)}>
								<Icon name="ClockIcon" />Schedule…
							</Button>
						{/if}
					</div>
				</Card.Content>
			</Card.Root>
		{/if}

		<Card.Root>
			<Card.Header>
				<Card.Title>Publishes</Card.Title>
				<Card.Description>Site and item publishes, scheduled ones first.</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if data.jobs.length === 0}
					<p class="text-sm text-muted-foreground">Nothing published from Hitchflow yet.</p>
				{:else}
					<Table.Root>
						<Table.Body>
							{#each [...data.jobs].sort((a, b) => (a.status === 'scheduled' ? -1 : 0) - (b.status === 'scheduled' ? -1 : 0)) as job (job.id)}
								<Table.Row>
									<Table.Cell>
										<div class="font-medium">
											{job.kind === 'site' ? 'Site' : 'Items'}: {job.label}
										</div>
										<div class="text-xs text-muted-foreground">
											{job.by} ·
											{#if job.status === 'scheduled' && job.scheduledFor}
												for {formatDateTime(job.scheduledFor)}
											{:else}
												{timeAgo(job.finishedAt ?? job.createdAt, clock.now)}
											{/if}
											{#if job.error}<span class="text-destructive"> · {job.error}</span>{/if}
										</div>
									</Table.Cell>
									<Table.Cell class="text-end">
										<Badge variant={STATUS[job.status].variant}>
											{#if job.status === 'publishing' || job.status === 'queued'}<Spinner
													class="size-3"
												/>{/if}
											{STATUS[job.status].label}
										</Badge>
										{#if job.canCancel}
											<Button
												size="sm"
												variant="ghost"
												onclick={() =>
													cancelJob({ siteId, jobId: job.id }).catch((e) =>
														toast.error(errorMessage(e))
													)}
											>
												Cancel
											</Button>
										{/if}
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>
