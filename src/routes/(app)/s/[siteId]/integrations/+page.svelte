<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		createHook,
		deleteHook,
		hookDeliveries,
		listHooks,
		redeliver,
		rotateHookSecret,
		testHook,
		updateHook
	} from '#lib/remote/integrations.remote.js';

	type Format = 'json' | 'slack' | 'discord';
	type Hook = NonNullable<typeof hooks.current>['hooks'][number];

	const siteId = $derived(page.params.siteId!);
	const hooks = $derived(listHooks(siteId));
	const data = $derived(hooks.current);

	// The deliveries of the hook whose history is open.
	let openId = $state<string | null>(null);
	const deliveries = $derived(openId ? hookDeliveries({ siteId, hookId: openId }) : null);

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.hooks(siteId)],
		() => {
			void hooks.refresh();
			void deliveries?.refresh();
		}
	);

	const FORMATS: Record<Format, { label: string; hint: string; placeholder: string }> = {
		json: {
			label: 'Any URL',
			hint: 'Signed JSON for your own code, Zapier, Make or n8n.',
			placeholder: 'https://example.com/hooks/review'
		},
		slack: {
			label: 'Slack',
			hint: 'A Slack incoming webhook: Slack app settings → Incoming Webhooks.',
			placeholder: 'https://hooks.slack.com/services/…'
		},
		discord: {
			label: 'Discord',
			hint: 'A Discord webhook: channel settings → Integrations → Webhooks.',
			placeholder: 'https://discord.com/api/webhooks/…'
		}
	};

	// ------------------------------------------------------------------ add and edit
	let formOpen = $state(false);
	let editing = $state<Hook | null>(null);
	let name = $state('');
	let url = $state('');
	let format = $state<Format>('json');
	let events = $state<string[]>([]);
	let projectId = $state('');
	let saving = $state(false);

	function startAdd() {
		editing = null;
		name = '';
		url = '';
		format = 'json';
		events = data?.events.map((e) => e.id) ?? [];
		projectId = '';
		formOpen = true;
	}
	function startEdit(hook: Hook) {
		editing = hook;
		name = hook.name;
		url = '';
		format = hook.format;
		events = [...hook.events];
		projectId = hook.projectId ?? '';
		formOpen = true;
	}

	let secret = $state<{ name: string; value: string } | null>(null);

	async function save(e: SubmitEvent) {
		e.preventDefault();
		saving = true;
		try {
			const chosen = events as Parameters<typeof createHook>[0]['events'];
			if (editing) {
				await updateHook({
					siteId,
					hookId: editing.id,
					name,
					url: url.trim() || undefined,
					format,
					events: chosen,
					projectId: projectId || null
				});
				toast.success('Webhook saved.');
			} else {
				const created = await createHook({
					siteId,
					name,
					url,
					format,
					events: chosen,
					projectId: projectId || null
				});
				if (format === 'json') secret = { name, value: created.secret };
				else toast.success(`Added. Send a test to check it reaches ${FORMATS[format].label}.`);
			}
			formOpen = false;
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			saving = false;
		}
	}

	// ------------------------------------------------------------------ actions
	let busy = $state<string | null>(null);
	async function run(key: string, action: () => Promise<unknown>, done?: string) {
		busy = key;
		try {
			await action();
			if (done) toast.success(done);
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			busy = null;
		}
	}

	async function test(hook: Hook) {
		busy = `test:${hook.id}`;
		try {
			const result = await testHook({ siteId, hookId: hook.id });
			if (result.ok) toast.success(`Delivered (${result.status}).`);
			else toast.error(result.error);
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			busy = null;
		}
	}

	async function rotate(hook: Hook) {
		if (!confirm(`Make a new signing secret for “${hook.name}”? The current one stops working.`))
			return;
		await run(`rotate:${hook.id}`, async () => {
			const { secret: value } = await rotateHookSecret({ siteId, hookId: hook.id });
			secret = { name: hook.name, value };
		});
	}

	const reviewName = (id: string | null) =>
		id ? (data?.projects.find((p) => p.id === id)?.name ?? 'A deleted review') : 'Every review';
	/** What happened to the hook's latest delivery. */
	function lastLine(hook: Hook) {
		const last = hook.lastAttempt;
		if (!last) return 'Nothing sent yet';
		const answer = last.responseStatus
			? `the receiver answered ${last.responseStatus}`
			: 'the receiver could not be reached';
		if (last.status === 'delivered')
			return `Last delivery ${timeAgo(hook.lastDeliveryAt ?? last.at)}`;
		if (last.status === 'failed') return `Last delivery failed ${timeAgo(last.at)}: ${answer}.`;
		return last.attempts ? `Retrying a delivery: ${answer}.` : 'Sending…';
	}
	const eventLabel = (id: string) =>
		id === 'ping' ? 'Test' : (data?.events.find((e) => e.id === id)?.label ?? id);

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied.');
		} catch {
			toast.error('Copy it from the box instead.');
		}
	}

	const VERIFY = `// Node.js: check X-Hitchflow-Signature before trusting a delivery.
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than 5 minutes
  const expected = createHmac('sha256', secret).update(\`\${t}.\${rawBody}\`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}`;
</script>

<PageHeader
	title="Integrations"
	description="Send review activity to Slack, Discord or your own systems as it happens."
>
	{#snippet actions()}
		{#if data}
			<Button size="sm" onclick={startAdd}><Icon name="PlusIcon" />Add webhook</Button>
		{/if}
	{/snippet}
</PageHeader>

<div class="flex max-w-4xl flex-col gap-4 p-4 md:p-6">
	{#if hooks.error}
		<p class="text-sm text-destructive">{errorMessage(hooks.error)}</p>
	{:else if !data}
		<Skeleton class="h-32 w-full" />
		<Skeleton class="h-32 w-full" />
	{:else if !data.hooks.length}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="WebhookIcon" /></Empty.Media>
				<Empty.Title>No webhooks yet</Empty.Title>
				<Empty.Description>
					Post new comments, replies and resolved threads to a Slack or Discord channel, or send
					them to your own code as signed JSON.
				</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button size="sm" onclick={startAdd}><Icon name="PlusIcon" />Add webhook</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		{#each data.hooks as hook (hook.id)}
			<Card.Root>
				<Card.Header>
					<Card.Title class="flex flex-wrap items-center gap-2">
						{hook.name}
						<Badge variant="outline">{FORMATS[hook.format].label}</Badge>
						{#if !hook.active}
							<Badge variant="destructive">Paused</Badge>
						{:else if hook.failures}
							<Badge variant="outline" class="text-amber-700 dark:text-amber-400">
								{hook.failures} failed in a row
							</Badge>
						{/if}
					</Card.Title>
					<Card.Description class="truncate font-mono text-xs">{hook.url}</Card.Description>
				</Card.Header>
				<Card.Content class="flex flex-col gap-2 text-sm">
					<p>
						<span class="text-muted-foreground">Sends:</span>
						{hook.events.map(eventLabel).join(', ')}
					</p>
					<p>
						<span class="text-muted-foreground">From:</span>
						{reviewName(hook.projectId)}
					</p>
					{#if !hook.active && hook.failures >= 20}
						<p class="text-xs text-destructive">
							Paused after {hook.failures} failed deliveries in a row. Check the address, then turn it
							back on.
						</p>
					{/if}
					<p
						class={[
							'text-xs',
							hook.lastAttempt && hook.lastAttempt.status !== 'delivered'
								? 'text-amber-700 dark:text-amber-400'
								: 'text-muted-foreground'
						]}
					>
						{lastLine(hook)}
					</p>
				</Card.Content>
				<Card.Footer class="flex flex-wrap gap-2">
					<Button size="sm" variant="outline" disabled={!!busy} onclick={() => test(hook)}>
						{#if busy === `test:${hook.id}`}<Spinner />{:else}<Icon name="SendIcon" />{/if}
						Send test
					</Button>
					<Button
						size="sm"
						variant="ghost"
						aria-expanded={openId === hook.id}
						onclick={() => (openId = openId === hook.id ? null : hook.id)}
					>
						<Icon name="ClockIcon" />Deliveries
					</Button>
					<Button size="sm" variant="ghost" onclick={() => startEdit(hook)}>
						<Icon name="PencilIcon" />Edit
					</Button>
					<Button
						size="sm"
						variant="ghost"
						disabled={!!busy}
						onclick={() =>
							run(
								`active:${hook.id}`,
								() => updateHook({ siteId, hookId: hook.id, active: !hook.active }),
								hook.active ? 'Paused.' : 'Turned on.'
							)}
					>
						<Icon name={hook.active ? 'PauseIcon' : 'PlayIcon'} />
						{hook.active ? 'Pause' : 'Turn on'}
					</Button>
					{#if hook.format === 'json'}
						<Button size="sm" variant="ghost" disabled={!!busy} onclick={() => rotate(hook)}>
							<Icon name="KeyIcon" />New secret
						</Button>
					{/if}
					<Button
						size="sm"
						variant="ghost"
						class="text-destructive"
						disabled={!!busy}
						onclick={() => {
							if (confirm(`Delete “${hook.name}”? Its delivery history goes too.`)) {
								void run(
									`delete:${hook.id}`,
									() => deleteHook({ siteId, hookId: hook.id }),
									'Deleted.'
								);
							}
						}}
					>
						<Icon name="Trash2Icon" />Delete
					</Button>
				</Card.Footer>
				{#if openId === hook.id}
					<Card.Content class="border-t pt-4">
						{#if deliveries?.error}
							<p class="text-sm text-destructive">{errorMessage(deliveries.error)}</p>
						{:else if !deliveries?.current}
							<Skeleton class="h-20 w-full" />
						{:else if !deliveries.current.length}
							<p class="text-sm text-muted-foreground">
								No deliveries yet. Send a test, or wait for the next review event.
							</p>
						{:else}
							<Table.Root>
								<Table.Header>
									<Table.Row>
										<Table.Head>Event</Table.Head>
										<Table.Head>Result</Table.Head>
										<Table.Head class="hidden sm:table-cell">When</Table.Head>
										<Table.Head class="w-24"></Table.Head>
									</Table.Row>
								</Table.Header>
								<Table.Body>
									{#each deliveries.current as d (d.id)}
										<Table.Row>
											<Table.Cell class="text-xs">{eventLabel(d.event)}</Table.Cell>
											<Table.Cell class="text-xs whitespace-normal">
												<Badge
													variant={d.status === 'delivered'
														? 'secondary'
														: d.status === 'failed'
															? 'destructive'
															: 'outline'}
												>
													{d.status === 'delivered'
														? 'Delivered'
														: d.status === 'failed'
															? 'Failed'
															: d.attempts
																? 'Retrying'
																: 'Sending'}
												</Badge>
												{#if d.responseStatus}<span class="ms-1 tabular-nums">
														{d.responseStatus}
													</span>{/if}
												{#if d.attempts > 1}
													<span class="ms-1 text-muted-foreground">· {d.attempts} tries</span>
												{/if}
												{#if d.error && d.status !== 'delivered'}
													<span class="block text-muted-foreground">{d.error}</span>
												{/if}
											</Table.Cell>
											<Table.Cell
												class="hidden text-xs text-muted-foreground sm:table-cell"
												title={formatDateTime(d.createdAt)}
											>
												{timeAgo(d.createdAt)}
											</Table.Cell>
											<Table.Cell class="text-end">
												{#if d.status === 'failed' && d.event !== 'ping'}
													<Button
														size="xs"
														variant="ghost"
														disabled={!!busy || !hook.active}
														onclick={() =>
															run(
																`redeliver:${d.id}`,
																() => redeliver({ siteId, hookId: hook.id, deliveryId: d.id }),
																'Sending again.'
															)}
													>
														Send again
													</Button>
												{/if}
											</Table.Cell>
										</Table.Row>
									{/each}
								</Table.Body>
							</Table.Root>
						{/if}
					</Card.Content>
				{/if}
			</Card.Root>
		{/each}
	{/if}
</div>

<Dialog.Root bind:open={formOpen}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{editing ? `Edit “${editing.name}”` : 'Add webhook'}</Dialog.Title>
			<Dialog.Description>{FORMATS[format].hint}</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={save}>
			<Field.Group>
				<ToggleGroup.Root
					type="single"
					variant="outline"
					size="sm"
					value={format}
					onValueChange={(v: string) => {
						if (v) format = v as Format;
					}}
					aria-label="Sends to"
				>
					{#each Object.entries(FORMATS) as [value, f] (value)}
						<ToggleGroup.Item {value}>{f.label}</ToggleGroup.Item>
					{/each}
				</ToggleGroup.Root>
				<Field.Field>
					<Field.Label for="hook-name">Name</Field.Label>
					<Input id="hook-name" bind:value={name} placeholder="e.g. #client-feedback" required />
				</Field.Field>
				<Field.Field>
					<Field.Label for="hook-url">Address</Field.Label>
					<Input
						id="hook-url"
						type="url"
						bind:value={url}
						placeholder={editing
							? 'Leave empty to keep the current address'
							: FORMATS[format].placeholder}
						required={!editing}
					/>
					{#if editing}
						<Field.Description>Now: {editing.url}</Field.Description>
					{/if}
				</Field.Field>
				<Field.Set>
					<Field.Legend variant="label">Events</Field.Legend>
					{#each data?.events ?? [] as ev (ev.id)}
						<Field.Field orientation="horizontal">
							<Checkbox
								id="event-{ev.id}"
								checked={events.includes(ev.id)}
								onCheckedChange={(on: boolean) =>
									(events = on ? [...events, ev.id] : events.filter((x) => x !== ev.id))}
							/>
							<Field.Label for="event-{ev.id}" class="font-normal">{ev.label}</Field.Label>
						</Field.Field>
					{/each}
				</Field.Set>
				<Field.Field>
					<Field.Label for="hook-project">Reviews</Field.Label>
					<NativeSelect.Root id="hook-project" bind:value={projectId}>
						<NativeSelect.Option value="">Every review on this site</NativeSelect.Option>
						{#each data?.projects ?? [] as p (p.id)}
							<NativeSelect.Option value={p.id}>{p.name}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={saving || !name.trim() || !events.length}>
						{#if saving}<Spinner />{/if}
						{editing ? 'Save' : 'Add webhook'}
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root open={!!secret} onOpenChange={(o: boolean) => !o && (secret = null)}>
	<Dialog.Content class="sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>Signing secret for “{secret?.name}”</Dialog.Title>
			<Dialog.Description>
				Copy it now: it won't be shown again. Each delivery carries an
				<code class="font-mono">X-Hitchflow-Signature</code> header your receiver can check with it.
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex gap-2">
			<Input readonly value={secret?.value ?? ''} aria-label="Signing secret" class="font-mono" />
			<Button variant="outline" onclick={() => secret && copy(secret.value)}>
				<Icon name="CopyIcon" />Copy
			</Button>
		</div>
		<details class="text-sm">
			<summary class="cursor-pointer text-muted-foreground">How to check a signature</summary>
			<pre class="mt-2 overflow-x-auto rounded-md bg-muted p-3 text-xs"><code>{VERIFY}</code></pre>
		</details>
		<Dialog.Footer>
			<Button onclick={() => (secret = null)}>Done</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
