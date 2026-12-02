<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import {
		listWebflowComments,
		replyToWebflowComment,
		resolveWebflowComment,
		webflowCommentReplies
	} from '#lib/remote/webflow-comments.remote.js';

	const siteId = $derived(page.params.siteId!);
	const comments = $derived(listWebflowComments(siteId));
	let filter = $state<'open' | 'resolved' | 'all'>('open');
	let selectedId = $state<string | null>(null);
	let reply = $state('');
	let sending = $state(false);

	const list = $derived(
		(comments.current?.comments ?? []).filter((c) =>
			filter === 'all' ? true : filter === 'open' ? !c.resolved : c.resolved
		)
	);
	const selected = $derived(comments.current?.comments.find((c) => c.id === selectedId) ?? null);
	const replies = $derived(
		selected ? webflowCommentReplies({ siteId, threadId: selected.id }) : null
	);

	async function send(event: SubmitEvent) {
		event.preventDefault();
		if (!selected || sending) return;
		sending = true;
		try {
			await replyToWebflowComment({ siteId, threadId: selected.id, content: reply });
			reply = '';
			toast.success('Reply posted to Webflow.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			sending = false;
		}
	}

	async function setResolved(resolved: boolean) {
		if (!selected) return;
		try {
			await resolveWebflowComment({ siteId, threadId: selected.id, resolved });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
</script>

<PageHeader
	title="Webflow comments"
	crumbs={[{ label: 'Review', href: `/s/${siteId}/review` }]}
	description="Comments left in the Webflow Designer. Reply and resolve them here; replies are posted to Webflow with your name."
>
	{#snippet actions()}
		<Button size="sm" variant="ghost" onclick={() => comments.refresh()}>
			<Icon name="RefreshCwIcon" /><span class="hidden sm:inline">Refresh</span>
		</Button>
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if comments.error}
		<p class="text-sm text-destructive">{errorMessage(comments.error)}</p>
	{:else if !comments.current}
		<Skeleton class="h-64 w-full" />
	{:else if !comments.current.available}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LockIcon" /></Empty.Media>
				<Empty.Title>Webflow comments aren't available</Empty.Title>
				<Empty.Description>
					This site's token can't read comments. Reconnect the site with a token that has the
					comments:read scope (and comments:write to reply and resolve).
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<ToggleGroup.Root
			type="single"
			variant="outline"
			size="sm"
			value={filter}
			onValueChange={(v: string) => {
				if (v) filter = v as typeof filter;
			}}
			aria-label="Show"
			class="self-start"
		>
			<ToggleGroup.Item value="open">Open</ToggleGroup.Item>
			<ToggleGroup.Item value="resolved">Resolved</ToggleGroup.Item>
			<ToggleGroup.Item value="all">All</ToggleGroup.Item>
		</ToggleGroup.Root>
		<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
			<ul class="flex flex-col divide-y rounded-lg border" aria-label="Webflow comments">
				{#each list as c (c.id)}
					<li>
						<button
							type="button"
							class={[
								'flex w-full flex-col gap-1 p-3 text-start hover:bg-muted/60',
								selectedId === c.id && 'bg-muted'
							]}
							onclick={() => {
								selectedId = c.id;
								reply = '';
							}}
						>
							<span class="flex items-center gap-2 text-xs">
								<span class="font-medium">{c.author}</span>
								<span class="truncate font-mono text-muted-foreground">{c.path}</span>
								{#if c.resolved}<Badge variant="secondary" class="text-[0.6rem]">
										Resolved
									</Badge>{/if}
								<span class="ms-auto text-muted-foreground">{timeAgo(c.lastUpdated)}</span>
							</span>
							<span class="line-clamp-2 text-sm">{c.content}</span>
						</button>
					</li>
				{:else}
					<li class="p-8 text-center text-sm text-muted-foreground">
						{filter === 'open' ? 'No open comments in Webflow.' : 'Nothing here.'}
					</li>
				{/each}
			</ul>

			{#if selected}
				<section class="flex flex-col gap-3 rounded-lg border p-4" aria-label="Comment">
					<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span class="font-mono">{selected.path}</span>
						{#if selected.breakpoint}<span>· {selected.breakpoint}</span>{/if}
						{#if selected.url}
							<a href={selected.url} target="_blank" rel="noopener" class="ms-auto hover:underline">
								Open page <Icon name="ExternalLinkIcon" class="inline size-3" />
							</a>
						{/if}
					</div>
					<div class="flex flex-col gap-1">
						<span class="text-xs">
							<span class="font-medium">{selected.author}</span>
							<time class="text-muted-foreground" title={formatDateTime(selected.createdOn)}>
								{timeAgo(selected.createdOn)}
							</time>
						</span>
						<p class="text-sm whitespace-pre-wrap">{selected.content}</p>
					</div>
					{#if replies?.error}
						<p class="text-sm text-destructive">{errorMessage(replies.error)}</p>
					{:else if !replies?.current}
						<Skeleton class="h-12 w-full" />
					{:else}
						<ol class="flex flex-col gap-3 border-s ps-3">
							{#each replies.current as r (r.id)}
								<li class="flex flex-col gap-1">
									<span class="text-xs">
										<span class="font-medium">{r.author}</span>
										<time class="text-muted-foreground">{timeAgo(r.createdOn)}</time>
									</span>
									<p class="text-sm whitespace-pre-wrap">{r.content}</p>
								</li>
							{/each}
						</ol>
					{/if}
					<form class="flex flex-col gap-2" onsubmit={send}>
						<Textarea
							bind:value={reply}
							placeholder="Reply in Webflow…"
							rows={2}
							maxlength={1800}
						/>
						<div class="flex flex-wrap gap-2">
							<Button type="submit" size="sm" disabled={sending || !reply.trim()}>Reply</Button>
							{#if selected.resolved}
								<Button size="sm" variant="outline" onclick={() => setResolved(false)}>
									Reopen
								</Button>
							{:else}
								<Button size="sm" variant="outline" onclick={() => setResolved(true)}>
									<Icon name="CheckIcon" /> Resolve
								</Button>
							{/if}
						</div>
					</form>
				</section>
			{:else}
				<p
					class="hidden rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground lg:block"
				>
					Choose a comment to read its replies.
				</p>
			{/if}
		</div>
	{/if}
</div>
