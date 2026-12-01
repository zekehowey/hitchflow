<!-- Live updates from Webflow for one site: turn webhooks on or off, or set them up by hand. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getLiveUpdates, setLiveUpdates } from '#lib/remote/sites.remote.js';
	import { clock, timeAgo } from '#lib/time.js';

	let { siteId, siteName }: { siteId: string; siteName: string } = $props();
	let open = $state(false);
	const status = $derived(open ? getLiveUpdates(siteId) : null);
	let busy = $state(false);
	let manual = $state<{ url: string; reason: string } | null>(null);

	async function set(on: boolean) {
		busy = true;
		manual = null;
		try {
			const result = await setLiveUpdates({ siteId, on });
			if (result?.mode === 'manual') manual = { url: result.url, reason: result.reason };
			else if (result?.mode === 'api') toast.success('Live updates are on.');
			else toast.success('Live updates are off.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<Button variant="ghost" size="sm" onclick={() => (open = true)}>
	<Icon name="RefreshCwIcon" />Live updates
</Button>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Live updates for {siteName}</Dialog.Title>
			<Dialog.Description>
				Changes made in Webflow show up here within seconds. Without them, Hitchflow catches up
				every three hours, and whenever someone opens an item to edit it.
			</Dialog.Description>
		</Dialog.Header>
		{#if !status?.current}
			<Spinner />
		{:else}
			{@const s = status.current}
			<div class="flex flex-wrap items-center gap-2 text-sm">
				{#if s.on}
					<Badge variant="secondary">On</Badge>
					<span class="text-muted-foreground">
						{s.registered
							? `${s.registered} webhooks registered with Webflow.`
							: 'Waiting for webhooks added in Webflow.'}
					</span>
				{:else}
					<Badge variant="outline">Off</Badge>
				{/if}
			</div>
			<p class="text-sm text-muted-foreground">
				{s.lastDeliveryAt
					? `Last update from Webflow ${timeAgo(s.lastDeliveryAt, clock.now)}.`
					: 'No updates received yet.'}
			</p>
			{#if manual}
				<div class="grid gap-2 rounded-md border p-3 text-sm">
					<p class="font-medium">{manual.reason}</p>
					<p>
						Add these webhooks by hand in Webflow: Site settings › Apps & integrations › Webhooks ›
						Add webhook, once for each trigger below, all with this URL:
					</p>
					<div class="flex gap-2">
						<Input readonly value={manual.url} class="font-mono text-xs" aria-label="Webhook URL" />
						<Button
							variant="outline"
							size="sm"
							onclick={() =>
								navigator.clipboard.writeText(manual!.url).then(() => toast.success('Copied.'))}
						>
							<Icon name="CopyIcon" />Copy
						</Button>
					</div>
					<ul class="list-disc ps-5 text-xs text-muted-foreground">
						{#each s.triggers as t (t)}<li><code>{t}</code></li>{/each}
					</ul>
					<p class="text-xs text-muted-foreground">
						Keep the URL private: it contains a secret. Turning live updates off and on again makes
						a new one.
					</p>
				</div>
			{/if}
			<Dialog.Footer>
				{#if s.on}
					<Button variant="outline" disabled={busy} onclick={() => set(false)}>Turn off</Button>
					<Button disabled={busy} onclick={() => set(true)}>
						{#if busy}<Spinner />{/if}Re-register
					</Button>
				{:else}
					<Button disabled={busy} onclick={() => set(true)}>
						{#if busy}<Spinner />{/if}Turn on
					</Button>
				{/if}
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
