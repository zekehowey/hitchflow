<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo, formatDateTime } from '#lib/time.js';
	import type { CanvasThread, NewThread, ReviewAnchor, ThreadStatus } from '#lib/review/types.js';

	interface Props {
		canvas: { token: string; host: string; startPath: string };
		threads: CanvasThread[] | undefined;
		threadsError?: unknown;
		/** Signed-in team members see internal threads and notes. */
		team: boolean;
		canComment: boolean;
		canDelete?: boolean;
		/** Guests: their name and email, asked for on their first comment. */
		guest?: { name: string; email: string };
		create: (input: NewThread) => Promise<{ id: string } | void>;
		reply: (threadId: string, body: string, internal: boolean) => Promise<unknown>;
		setStatus: (threadId: string, status: ThreadStatus) => Promise<unknown>;
		setVisibility?: (threadId: string, visibility: 'public' | 'internal') => Promise<unknown>;
		remove?: (threadId: string) => Promise<unknown>;
	}

	let {
		canvas,
		threads,
		threadsError,
		team,
		canComment,
		canDelete = false,
		guest = $bindable(),
		create,
		reply,
		setStatus,
		setVisibility,
		remove
	}: Props = $props();

	const DEVICES = {
		desktop: { label: 'Desktop', width: null, icon: 'MonitorIcon' },
		tablet: { label: 'Tablet', width: 768, icon: 'TabletIcon' },
		mobile: { label: 'Phone', width: 390, icon: 'SmartphoneIcon' }
	} as const;
	type Device = keyof typeof DEVICES;

	// The token and host are fixed for this canvas: a refreshed query must not reload the frame.
	const base = untrack(() => `/_r/${canvas.token}/${canvas.host}`);
	const host = untrack(() => canvas.host);

	let frame = $state<HTMLIFrameElement>();
	let src = $state(untrack(() => base + canvas.startPath));
	let path = $state(untrack(() => canvas.startPath.split('?')[0] || '/'));
	let pageTitle = $state<string | null>(null);
	let loading = $state(true);
	let mode = $state<'browse' | 'comment'>('browse');
	let device = $state<Device>('desktop');
	let scope = $state<'page' | 'all'>('page');
	let showResolved = $state(false);
	let selectedId = $state<string | null>(null);
	let pendingFocus: string | null = null;
	const detached = new SvelteSet<string>();
	let address = $state(untrack(() => canvas.startPath));

	let draft = $state<{ anchor: ReviewAnchor; path: string; title: string | null } | null>(null);
	let draftBody = $state('');
	let draftInternal = $state(false);
	let posting = $state(false);
	let replyBody = $state('');
	let replyInternal = $state(false);
	let replying = $state(false);

	const all = $derived(threads ?? []);
	const visible = $derived(
		all.filter(
			(t) => (showResolved || t.status !== 'resolved') && (scope === 'all' || t.pagePath === path)
		)
	);
	const onPage = $derived(
		all.filter((t) => t.pagePath === path && (showResolved || t.status !== 'resolved'))
	);
	const selected = $derived(all.find((t) => t.id === selectedId) ?? null);
	const openCount = $derived(all.filter((t) => t.status !== 'resolved').length);
	const needsName = $derived(!!guest && !guest.name.trim());
	// Asked once: the fields stay put while the guest types, and go after their first post.
	let askName = $state(untrack(() => !!guest && !guest.name.trim()));

	function post(message: Record<string, unknown>) {
		frame?.contentWindow?.postMessage({ ...message, source: 'hitchflow-app' }, '*');
	}

	// Pins: only a number and status go into the frame (the site's own scripts can read them).
	$effect(() => {
		const pins = onPage.map((t) => ({
			id: t.id,
			label: String(t.number),
			status: t.status,
			title: `#${t.number}`,
			anchor: t.anchor
		}));
		if (draft && draft.path === path) {
			pins.push({
				id: 'draft',
				label: '+',
				status: 'draft' as ThreadStatus,
				title: 'New comment',
				anchor: draft.anchor
			});
		}
		if (!loading) post({ type: 'pins', pins: $state.snapshot(pins) });
	});
	$effect(() => {
		if (!loading) post({ type: 'mode', mode });
	});
	$effect(() => {
		if (!loading && selectedId) post({ type: 'focus', id: selectedId });
	});

	onMount(() => {
		const onMessage = (event: MessageEvent) => {
			if (!frame || event.source !== frame.contentWindow) return;
			const m = event.data as Record<string, unknown> | null;
			if (!m || m.source !== 'hitchflow-agent' || typeof m.type !== 'string') return;
			if (m.type === 'hello' && typeof m.path === 'string') {
				path = m.path.split('?')[0] || '/';
				address = m.path;
				pageTitle = typeof m.title === 'string' ? m.title : null;
				loading = false;
				detached.clear();
				post({ type: 'mode', mode });
				if (pendingFocus) {
					selectedId = pendingFocus;
					pendingFocus = null;
				}
			} else if (m.type === 'place' && typeof m.path === 'string' && m.anchor) {
				if (!canComment) return;
				draft = {
					anchor: m.anchor as ReviewAnchor,
					path: m.path.split('?')[0] || '/',
					title: typeof m.title === 'string' ? m.title.slice(0, 300) : null
				};
				selectedId = null;
				queueMicrotask(() => document.getElementById('review-draft')?.focus());
			} else if (m.type === 'open' && typeof m.id === 'string') {
				if (m.id === 'draft') return;
				selectedId = m.id;
				scope = 'page';
			} else if (m.type === 'detached' && Array.isArray(m.ids)) {
				detached.clear();
				for (const id of m.ids) if (typeof id === 'string') detached.add(id);
			} else if (m.type === 'blocked') {
				toast.info('Forms are switched off while reviewing.');
			}
		};
		addEventListener('message', onMessage);
		return () => removeEventListener('message', onMessage);
	});

	function navigate(to: string) {
		const target = to.startsWith('/') ? to : `/${to}`;
		const url = base + target;
		loading = true;
		// The frame may have moved away from `src` by itself: setting the same value again
		// would be skipped, so navigate it directly.
		if (src === url && frame) frame.src = url;
		else src = url;
	}

	function openThread(thread: CanvasThread) {
		selectedId = thread.id;
		replyBody = '';
		if (thread.pagePath !== path) {
			pendingFocus = thread.id;
			navigate(thread.pagePath);
		}
	}

	async function submitDraft(event: SubmitEvent) {
		event.preventDefault();
		if (!draft || posting) return;
		if (needsName) {
			toast.error('Enter your name first.');
			return;
		}
		posting = true;
		try {
			const result = await create({
				pagePath: draft.path,
				pageTitle: draft.title,
				anchor: $state.snapshot(draft.anchor),
				body: draftBody,
				visibility: draftInternal ? 'internal' : 'public'
			});
			draft = null;
			draftBody = '';
			draftInternal = false;
			askName = false;
			if (result?.id) selectedId = result.id;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			posting = false;
		}
	}

	async function submitReply(event: SubmitEvent) {
		event.preventDefault();
		if (!selected || replying) return;
		if (needsName) {
			toast.error('Enter your name first.');
			return;
		}
		replying = true;
		try {
			await reply(selected.id, replyBody, replyInternal);
			askName = false;
			replyBody = '';
			replyInternal = false;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			replying = false;
		}
	}

	/** Cmd/Ctrl+Enter posts. */
	function submitOnShortcut(event: KeyboardEvent) {
		if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			(event.currentTarget as HTMLTextAreaElement).form?.requestSubmit();
		}
	}

	async function run(action: () => Promise<unknown>) {
		try {
			await action();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	const STATUS_LABEL: Record<ThreadStatus, string> = {
		open: 'Open',
		in_progress: 'In progress',
		resolved: 'Resolved'
	};
	const statusClass = (s: ThreadStatus) =>
		s === 'resolved'
			? 'bg-emerald-600 text-white'
			: s === 'in_progress'
				? 'bg-amber-600 text-white'
				: 'bg-rose-600 text-white';
</script>

<div class="flex min-h-0 flex-1 flex-col lg:flex-row">
	<!-- Canvas -->
	<div class="flex min-h-[60svh] min-w-0 flex-1 flex-col border-b lg:border-e lg:border-b-0">
		<div class="flex flex-wrap items-center gap-2 border-b p-2">
			{#if canComment}
				<ToggleGroup.Root
					type="single"
					variant="outline"
					size="sm"
					value={mode}
					onValueChange={(v: string) => {
						if (v) mode = v as typeof mode;
					}}
					aria-label="Mode"
				>
					<ToggleGroup.Item value="browse" aria-label="Browse">
						<Icon name="MousePointerClickIcon" /> Browse
					</ToggleGroup.Item>
					<ToggleGroup.Item value="comment" aria-label="Comment">
						<Icon name="MessageSquareIcon" /> Comment
					</ToggleGroup.Item>
				</ToggleGroup.Root>
			{/if}
			<ToggleGroup.Root
				type="single"
				variant="outline"
				size="sm"
				value={device}
				onValueChange={(v: string) => {
					if (v) device = v as Device;
				}}
				aria-label="Screen size"
			>
				<Tooltip.Provider>
					{#each Object.entries(DEVICES) as [key, d] (key)}
						<Tooltip.Root>
							<Tooltip.Trigger>
								{#snippet child({ props })}
									<ToggleGroup.Item {...props} value={key} aria-label={d.label}>
										<Icon name={d.icon} />
									</ToggleGroup.Item>
								{/snippet}
							</Tooltip.Trigger>
							<Tooltip.Content>{d.label}{d.width ? ` (${d.width}px)` : ''}</Tooltip.Content>
						</Tooltip.Root>
					{/each}
				</Tooltip.Provider>
			</ToggleGroup.Root>
			<form
				class="flex min-w-48 flex-1 items-center gap-1"
				onsubmit={(e) => {
					e.preventDefault();
					navigate(address.trim() || '/');
				}}
			>
				<span class="hidden text-xs text-muted-foreground sm:inline">{host}</span>
				<Input
					class="h-8 font-mono text-xs"
					bind:value={address}
					aria-label="Page address"
					spellcheck={false}
				/>
			</form>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Reload"
				onclick={() => navigate(address || '/')}
			>
				<Icon name="RefreshCwIcon" />
			</Button>
		</div>
		{#if mode === 'comment'}
			<p class="border-b bg-primary/5 px-3 py-1.5 text-xs text-primary">
				Click anything on the page to leave a comment there. Links don't open in comment mode.
			</p>
		{/if}
		<div class="relative flex min-h-0 flex-1 justify-center overflow-auto bg-muted/40">
			<iframe
				bind:this={frame}
				{src}
				title="Site under review"
				sandbox="allow-scripts allow-popups"
				referrerpolicy="no-referrer"
				class="h-full min-h-[60svh] border-0 bg-white"
				class:shadow-lg={device !== 'desktop'}
				style:width={DEVICES[device].width ? `${DEVICES[device].width}px` : '100%'}
				style:max-width="100%"
				onload={() => {
					// A page without the agent (an error page, an image) never says hello.
					setTimeout(() => (loading = false), 1500);
				}}
			></iframe>
			{#if loading}
				<div class="pointer-events-none absolute inset-0 flex items-start justify-center p-8">
					<div class="flex w-full max-w-3xl flex-col gap-4">
						<Skeleton class="h-12 w-full" />
						<Skeleton class="h-64 w-full" />
						<Skeleton class="h-6 w-2/3" />
						<Skeleton class="h-6 w-1/2" />
					</div>
				</div>
			{/if}
		</div>
	</div>

	<!-- Threads -->
	<aside class="flex w-full shrink-0 flex-col lg:w-96" aria-label="Comments">
		<div class="flex items-center gap-2 border-b p-2">
			<ToggleGroup.Root
				type="single"
				size="sm"
				value={scope}
				onValueChange={(v: string) => {
					if (v) scope = v as typeof scope;
				}}
				aria-label="Which comments"
			>
				<ToggleGroup.Item value="page">This page</ToggleGroup.Item>
				<ToggleGroup.Item value="all">All pages</ToggleGroup.Item>
			</ToggleGroup.Root>
			<label class="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
				<Checkbox bind:checked={showResolved} aria-label="Show resolved" />
				Resolved
			</label>
		</div>

		<div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
			{#if draft}
				<form class="flex flex-col gap-2 border-b bg-primary/5 p-3" onsubmit={submitDraft}>
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>New comment on <span class="font-mono">{draft.path}</span></span>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label="Cancel"
							onclick={() => {
								draft = null;
								draftBody = '';
							}}
						>
							<Icon name="XIcon" />
						</Button>
					</div>
					{#if guest && askName}
						{@render guestFields()}
					{/if}
					<Textarea
						id="review-draft"
						bind:value={draftBody}
						placeholder="What should change here?"
						rows={3}
						required
						onkeydown={submitOnShortcut}
					/>
					<div class="flex items-center gap-2">
						{#if team}
							<label class="flex items-center gap-1.5 text-xs">
								<Checkbox bind:checked={draftInternal} />
								Team only
							</label>
						{/if}
						<Button type="submit" size="sm" class="ms-auto" disabled={posting || !draftBody.trim()}>
							{posting ? 'Posting…' : 'Post'}
						</Button>
					</div>
				</form>
			{/if}

			{#if selected}
				<section
					class="flex flex-col gap-3 border-b p-3"
					aria-label={`Comment #${selected.number}`}
				>
					<div class="flex items-center gap-2">
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label="Back to all comments"
							onclick={() => (selectedId = null)}
						>
							<Icon name="ChevronLeftIcon" />
						</Button>
						<span class="text-sm font-medium">#{selected.number}</span>
						<span class={['rounded px-1.5 py-0.5 text-[0.65rem]', statusClass(selected.status)]}>
							{STATUS_LABEL[selected.status]}
						</span>
						{#if selected.visibility === 'internal'}
							<Badge variant="outline" class="text-[0.65rem]">Team only</Badge>
						{/if}
					</div>
					<button
						type="button"
						class="truncate text-start font-mono text-xs text-muted-foreground hover:underline"
						onclick={() => openThread(selected)}
					>
						{selected.pagePath} · {selected.anchor.breakpoint}
					</button>
					{#if detached.has(selected.id) && selected.pagePath === path}
						<p class="text-xs text-amber-700 dark:text-amber-400">
							The element this was left on has changed or moved. The pin shows where it was.
						</p>
					{/if}
					<ol class="flex flex-col gap-3">
						{#each selected.comments as c (c.id)}
							<li class={['flex flex-col gap-1', c.internal && 'rounded-md bg-amber-500/10 p-2']}>
								<div class="flex items-center gap-2 text-xs">
									<span class="font-medium">{c.author}</span>
									{#if c.guest}<Badge variant="secondary" class="text-[0.6rem]">Guest</Badge>{/if}
									{#if c.internal}<Badge variant="outline" class="text-[0.6rem]">
											Team note
										</Badge>{/if}
									<time
										class="text-muted-foreground"
										datetime={c.createdAt}
										title={formatDateTime(c.createdAt)}
									>
										{timeAgo(c.createdAt)}
									</time>
								</div>
								<p class="text-sm break-words whitespace-pre-wrap">{c.body}</p>
							</li>
						{/each}
					</ol>
					{#if canComment}
						<form class="flex flex-col gap-2" onsubmit={submitReply}>
							{#if guest && askName}
								{@render guestFields()}
							{/if}
							<Textarea
								bind:value={replyBody}
								placeholder="Reply…"
								rows={2}
								onkeydown={submitOnShortcut}
							/>
							<div class="flex flex-wrap items-center gap-2">
								{#if team}
									<label class="flex items-center gap-1.5 text-xs">
										<Checkbox bind:checked={replyInternal} />
										Team note
									</label>
								{/if}
								<Button
									type="submit"
									size="sm"
									class="ms-auto"
									disabled={replying || !replyBody.trim()}
								>
									Reply
								</Button>
							</div>
						</form>
						<div class="flex flex-wrap gap-2">
							{#if selected.status === 'resolved'}
								<Button
									size="sm"
									variant="outline"
									onclick={() => run(() => setStatus(selected.id, 'open'))}
								>
									Reopen
								</Button>
							{:else}
								<Button
									size="sm"
									variant="outline"
									onclick={() => run(() => setStatus(selected.id, 'resolved'))}
								>
									<Icon name="CheckIcon" /> Resolve
								</Button>
								{#if team && selected.status === 'open'}
									<Button
										size="sm"
										variant="ghost"
										onclick={() => run(() => setStatus(selected.id, 'in_progress'))}
									>
										In progress
									</Button>
								{/if}
							{/if}
							{#if team && setVisibility}
								<Button
									size="sm"
									variant="ghost"
									onclick={() =>
										run(() =>
											setVisibility(
												selected.id,
												selected.visibility === 'internal' ? 'public' : 'internal'
											)
										)}
								>
									<Icon name={selected.visibility === 'internal' ? 'EyeIcon' : 'EyeOffIcon'} />
									{selected.visibility === 'internal' ? 'Show to guests' : 'Hide from guests'}
								</Button>
							{/if}
							{#if canDelete && remove}
								<Button
									size="sm"
									variant="ghost"
									class="text-destructive"
									onclick={() => {
										if (confirm(`Delete comment #${selected.number} and its replies?`)) {
											const id = selected.id;
											selectedId = null;
											void run(() => remove(id));
										}
									}}
								>
									<Icon name="Trash2Icon" /> Delete
								</Button>
							{/if}
						</div>
					{/if}
				</section>
			{/if}

			{#if threadsError}
				<p class="p-3 text-sm text-destructive">{errorMessage(threadsError)}</p>
			{:else if !threads}
				<div class="flex flex-col gap-2 p-3">
					<Skeleton class="h-14 w-full" /><Skeleton class="h-14 w-full" /><Skeleton
						class="h-14 w-full"
					/>
				</div>
			{:else if !selected}
				{#if visible.length === 0}
					<div
						class="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted-foreground"
					>
						<Icon name="MessageSquareIcon" class="size-6" />
						{#if all.length === 0}
							<p>No comments yet.</p>
							{#if canComment}<p>
									Switch to <strong>Comment</strong> and click anything on the page.
								</p>{/if}
						{:else}
							<p>
								No {showResolved ? '' : 'open '}comments {scope === 'page' ? 'on this page' : ''}.
							</p>
						{/if}
					</div>
				{:else}
					<ul class="flex flex-col">
						{#each visible as t (t.id)}
							<li>
								<button
									type="button"
									class="flex w-full flex-col gap-1 border-b p-3 text-start hover:bg-muted/60"
									onclick={() => openThread(t)}
								>
									<span class="flex items-center gap-2 text-xs">
										<span
											class={[
												'grid size-5 place-items-center rounded-full text-[0.65rem] font-semibold',
												statusClass(t.status)
											]}
										>
											{t.number}
										</span>
										<span class="font-medium">{t.author}</span>
										{#if t.visibility === 'internal'}
											<Badge variant="outline" class="text-[0.6rem]">Team only</Badge>
										{/if}
										<span class="ms-auto text-muted-foreground">{timeAgo(t.createdAt)}</span>
									</span>
									<span class="line-clamp-2 text-sm">{t.comments[0]?.body ?? ''}</span>
									<span class="flex items-center gap-2 text-xs text-muted-foreground">
										{#if scope === 'all'}<span class="truncate font-mono">{t.pagePath}</span>{/if}
										{#if t.comments.length > 1}
											<span>
												{t.comments.length - 1}
												{t.comments.length === 2 ? 'reply' : 'replies'}
											</span>
										{/if}
										{#if detached.has(t.id) && t.pagePath === path}
											<span class="text-amber-700 dark:text-amber-400">Element changed</span>
										{/if}
									</span>
								</button>
							</li>
						{/each}
					</ul>
				{/if}
			{/if}
		</div>
		<p class="border-t p-2 text-xs text-muted-foreground">
			{openCount} open · {all.length} total{pageTitle ? ` · ${pageTitle}` : ''}
		</p>
	</aside>
</div>

{#snippet guestFields()}
	{#if guest}
		<div class="grid grid-cols-2 gap-2">
			<div class="flex flex-col gap-1">
				<Label for="guest-name" class="text-xs">Your name</Label>
				<Input id="guest-name" bind:value={guest.name} autocomplete="name" required />
			</div>
			<div class="flex flex-col gap-1">
				<Label for="guest-email" class="text-xs">Email (optional)</Label>
				<Input id="guest-email" type="email" bind:value={guest.email} autocomplete="email" />
			</div>
		</div>
	{/if}
{/snippet}
