<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { page } from '$app/state';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDate } from '#lib/time.js';
	import { createLink, listLinks, updateLink } from '#lib/remote/review.remote.js';

	let {
		open = $bindable(false),
		siteId,
		projectId,
		live = true
	}: {
		open: boolean;
		siteId: string;
		projectId: string;
		/** A website review, which can also be reviewed on the live site. */
		live?: boolean;
	} = $props();

	const links = $derived(open ? listLinks({ siteId, projectId }) : null);

	let label = $state('Client link');
	let password = $state('');
	let expires = $state('');
	let canComment = $state(true);
	let busy = $state(false);
	let created = $state<{ url: string; embedUrl: string | null } | null>(null);
	const snippet = $derived(
		`<script src="${page.url.origin}/api/review-embed/script" async></` + 'script>'
	);

	async function create(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			created = await createLink({
				siteId,
				projectId,
				label,
				password: password || undefined,
				// End of the chosen day, in the viewer's time zone.
				expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
				canComment
			});
			password = '';
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	async function change(linkId: string, patch: { paused?: boolean; revoke?: boolean }) {
		try {
			await updateLink({ siteId, projectId, linkId, ...patch });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	const copy = (text: string, what = 'Link') =>
		void navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`));
</script>

<Dialog.Root bind:open onOpenChange={(o) => !o && (created = null)}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Share this review</Dialog.Title>
			<Dialog.Description>
				Anyone with a link can see the site and its shared comments, without an account. Team-only
				comments and notes stay hidden.
			</Dialog.Description>
		</Dialog.Header>

		{#if created}
			<div class="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3">
				<p class="text-sm font-medium">Link ready. Copy it now: it's shown only once.</p>
				<div class="flex flex-col gap-1">
					<span class="text-xs text-muted-foreground">Review in the app</span>
					<div class="flex gap-2">
						<Input value={created.url} readonly class="font-mono text-xs" aria-label="Share link" />
						<Button size="sm" onclick={() => copy(created!.url)}>
							<Icon name="CopyIcon" />Copy
						</Button>
					</div>
				</div>
				{#if created.embedUrl}
					<div class="flex flex-col gap-1">
						<span class="text-xs text-muted-foreground">
							Or on the live site, once the review script is installed (below). Use this for
							password-protected pages and anything behind a login.
						</span>
						<div class="flex gap-2">
							<Input
								value={created.embedUrl}
								readonly
								class="font-mono text-xs"
								aria-label="Live site link"
							/>
							<Button size="sm" variant="outline" onclick={() => copy(created!.embedUrl!)}>
								<Icon name="CopyIcon" />Copy
							</Button>
						</div>
					</div>
				{/if}
				<Button size="sm" variant="ghost" class="self-start" onclick={() => (created = null)}>
					Make another
				</Button>
			</div>
		{:else}
			<form onsubmit={create}>
				<Field.Group>
					<Field.Field>
						<Field.Label for="link-label">Label</Field.Label>
						<Input id="link-label" bind:value={label} required maxlength={100} />
						<Field.Description>
							Only your team sees this, e.g. who you sent it to.
						</Field.Description>
					</Field.Field>
					<div class="grid gap-4 sm:grid-cols-2">
						<Field.Field>
							<Field.Label for="link-password">Password (optional)</Field.Label>
							<Input
								id="link-password"
								type="password"
								bind:value={password}
								autocomplete="new-password"
							/>
						</Field.Field>
						<Field.Field>
							<Field.Label for="link-expires">Expires (optional)</Field.Label>
							<Input id="link-expires" type="date" bind:value={expires} />
						</Field.Field>
					</div>
					<Field.Field orientation="horizontal">
						<Switch id="link-comment" bind:checked={canComment} />
						<Field.Label for="link-comment">People with the link can comment</Field.Label>
					</Field.Field>
					<Dialog.Footer>
						<Button type="submit" disabled={busy || !label.trim()}>Create link</Button>
					</Dialog.Footer>
				</Field.Group>
			</form>
		{/if}

		<div class="flex flex-col gap-2">
			<h3 class="text-sm font-medium">Links</h3>
			{#if links?.error}
				<p class="text-sm text-destructive">{errorMessage(links.error)}</p>
			{:else if !links?.current}
				<Skeleton class="h-12 w-full" />
			{:else if links.current.length === 0}
				<p class="text-sm text-muted-foreground">No links yet.</p>
			{:else}
				<ul class="flex flex-col divide-y rounded-lg border">
					{#each links.current as l (l.id)}
						<li class="flex flex-wrap items-center gap-2 p-2 text-sm">
							<span class="font-medium">{l.label}</span>
							{#if l.hasPassword}<Badge variant="outline">
									<Icon name="LockIcon" />Password
								</Badge>{/if}
							{#if !l.canComment}<Badge variant="outline">View only</Badge>{/if}
							{#if l.paused}<Badge variant="secondary">Paused</Badge>{/if}
							{#if l.expiresAt}
								<span class="text-xs text-muted-foreground">until {formatDate(l.expiresAt)}</span>
							{/if}
							<span class="ms-auto flex gap-1">
								{#if l.canComment}
									<Button
										size="xs"
										variant="ghost"
										onclick={() => change(l.id, { paused: !l.paused })}
									>
										<Icon name={l.paused ? 'PlayIcon' : 'PauseIcon'} />
										{l.paused ? 'Resume comments' : 'Pause comments'}
									</Button>
								{/if}
								<Button
									size="xs"
									variant="ghost"
									class="text-destructive"
									onclick={() => {
										if (confirm(`Turn off “${l.label}”? It stops working right away.`))
											void change(l.id, { revoke: true });
									}}
								>
									Revoke
								</Button>
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
		{#if live}
			<details class="group rounded-lg border p-3 text-sm">
				<summary class="cursor-pointer font-medium">Review on the live site</summary>
				<div class="mt-2 flex flex-col gap-2 text-muted-foreground">
					<p>
						Add this once to the site's <strong>head code</strong> (Site settings › Custom code), then
						publish. Visitors don't see anything: the comments panel opens only from a review link's “live
						site” address, for that browser tab.
					</p>
					<div class="flex gap-2">
						<Input value={snippet} readonly class="font-mono text-xs" aria-label="Review script" />
						<Button size="sm" variant="outline" onclick={() => copy(snippet, 'Script')}>
							<Icon name="CopyIcon" />Copy
						</Button>
					</div>
					<p class="text-xs">
						The panel opens only on this review's own site addresses. To stop reviewing in a tab,
						use the panel's <strong>Exit</strong> button.
					</p>
				</div>
			</details>
		{/if}
	</Dialog.Content>
</Dialog.Root>
