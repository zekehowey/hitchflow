<script lang="ts">
	import { eventValue } from '#lib/utils.js';
	import { onMount, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import {
		STATUS_CLASS,
		pageLabel,
		type CanvasThread,
		type CommentExtras,
		type NewThread,
		type ReviewAnchor,
		type ReviewAttachment,
		type ReviewFile,
		type ReviewPerson,
		type ReviewRound,
		type ThreadPatch,
		type ThreadStatus
	} from '#lib/review/types.js';
	import type { Snippet } from 'svelte';
	import CommentComposer from './comment-composer.svelte';
	import ReviewThread from './review-thread.svelte';
	import SuggestionDiff from './suggestion-diff.svelte';
	import FileSurface from './file-surface.svelte';

	interface Props {
		canvas: { token: string; host: string; startPath: string };
		threads: CanvasThread[] | undefined;
		threadsError?: unknown;
		/** Signed-in team members see internal threads and notes, and triage. */
		team: boolean;
		canComment: boolean;
		canDelete?: boolean;
		/** The team, for assignees and @mentions. */
		people?: ReviewPerson[];
		/** The current round, and the closed ones. */
		round: number;
		rounds?: ReviewRound[];
		/** Open this thread first (e.g. from the inbox). */
		initialThread?: string | null;
		/** Guests: their name and email, asked for on their first comment. */
		guest?: { name: string; email: string };
		upload?: (file: File) => Promise<ReviewAttachment>;
		uploadShot?: (threadId: string, image: Blob) => Promise<unknown>;
		create: (input: NewThread) => Promise<{ id: string } | void>;
		reply: (
			threadId: string,
			body: string,
			internal: boolean,
			extras: CommentExtras
		) => Promise<unknown>;
		update: (threadId: string, patch: ThreadPatch) => Promise<unknown>;
		remove?: (threadId: string) => Promise<unknown>;
		/** Shown under the toolbar for the page in view (e.g. its CMS item). */
		pageExtra?: Snippet<[string]>;
		/** Shown in an open thread (e.g. applying a suggestion to the CMS). */
		threadExtra?: Snippet<[CanvasThread]>;
		/**
		 * Embed mode: this is the panel docked on the live site (the embed script's iframe), so
		 * there is no frame here: the agent runs in the parent window.
		 */
		embed?: boolean;
		mode?: Mode;
		/** A `files` review: images and PDFs instead of a website. */
		files?: ReviewFile[];
		/** Managers add files (returns what was added) and remove them. */
		addFiles?: (files: File[]) => Promise<ReviewFile[]>;
		removeFile?: (fileId: string) => Promise<unknown>;
	}
	type Mode = 'browse' | 'comment' | 'edit';

	let {
		canvas,
		threads,
		threadsError,
		team,
		canComment,
		canDelete = false,
		people = [],
		round,
		rounds = [],
		initialThread = null,
		guest = $bindable(),
		upload,
		uploadShot,
		create,
		reply,
		update,
		remove,
		pageExtra,
		threadExtra,
		embed = false,
		mode = $bindable('browse'),
		files,
		addFiles,
		removeFile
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
	/** A `files` review shows files, in place of the website's frame. */
	const fileMode = untrack(() => files !== undefined);
	let surface = $state<{ receive: (message: Record<string, unknown>) => void }>();
	let filePath = $state(untrack(() => canvas.startPath));
	let addingFiles = $state(false);
	let filePicker = $state<HTMLInputElement>();
	let path = $state(untrack(() => canvas.startPath.split('?')[0] || '/'));
	let pageTitle = $state<string | null>(null);
	let loading = $state(true);
	let device = $state<Device>('desktop');
	let scope = $state<'page' | 'all'>('page');
	let showResolved = $state(false);
	let roundFilter = $state<number | 'all'>(untrack(() => round));
	let selectedId = $state<string | null>(null);
	let pendingFocus: string | null = null;
	const detached = new SvelteSet<string>();
	let address = $state(untrack(() => canvas.startPath));

	let draft = $state<{
		anchor: ReviewAnchor;
		path: string;
		title: string | null;
		shot: number | null;
		suggestion: { before: string; after: string } | null;
	} | null>(null);
	let draftBody = $state('');
	let draftInternal = $state(false);
	let draftAttachments = $state<ReviewAttachment[]>([]);
	let draftMentions = $state<string[]>([]);
	let draftPreview = $state<string | null>(null);
	let draftShotFailed = $state(false);
	let posting = $state(false);
	// Asked once: the fields stay put while the guest types, and go after their first post.
	let askName = $state(untrack(() => !!guest && !guest.name.trim()));

	// A new round started (here or by someone else): follow it if we were on the current one.
	let lastRound = untrack(() => round);
	$effect(() => {
		if (round !== lastRound) {
			if (roundFilter === lastRound) roundFilter = round;
			lastRound = round;
		}
	});

	const all = $derived(threads ?? []);
	const inRound = $derived(all.filter((t) => roundFilter === 'all' || t.round === roundFilter));
	const visible = $derived(
		inRound.filter(
			(t) => (showResolved || t.status !== 'resolved') && (scope === 'all' || t.pagePath === path)
		)
	);
	const onPage = $derived(
		inRound.filter((t) => t.pagePath === path && (showResolved || t.status !== 'resolved'))
	);
	const selected = $derived(all.find((t) => t.id === selectedId) ?? null);
	const openCount = $derived(inRound.filter((t) => t.status !== 'resolved').length);
	const labelSuggestions = $derived([...new Set(all.flatMap((t) => t.labels))].sort());

	/** The window the agent runs in: the frame, or (embedded) the site around this panel. */
	function peer() {
		if (!embed) return frame?.contentWindow ?? null;
		return window.parent === window ? null : window.parent;
	}
	function post(message: Record<string, unknown>) {
		// Called from effects: whatever the surface reads or writes must not become a dependency.
		if (fileMode) untrack(() => surface?.receive(message));
		else peer()?.postMessage({ ...message, source: 'hitchflow-app' }, '*');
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

	// Opening a thread from a link (the inbox): once, when the threads arrive.
	let opened = false;
	$effect(() => {
		// Embedded, the page in view is known only once the agent says hello.
		if (opened || !initialThread || !threads || (embed && loading)) return;
		opened = true;
		const thread = threads.find((t) => t.id === initialThread);
		if (thread) {
			roundFilter = 'all';
			untrack(() => openThread(thread));
		}
	});

	// Screenshots arrive from the agent a moment after the pin is placed. Plain maps: bookkeeping
	// for a pending upload, never shown.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const shots = new Map<number, Blob | null>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const shotWaiters = new Map<number, (blob: Blob | null) => void>();
	function shotFor(id: number): Promise<Blob | null> {
		if (shots.has(id)) return Promise.resolve(shots.get(id)!);
		return new Promise((resolve) => {
			shotWaiters.set(id, resolve);
			setTimeout(() => {
				if (shotWaiters.get(id) === resolve) {
					shotWaiters.delete(id);
					resolve(null);
				}
			}, 30_000);
		});
	}
	function setPreview(url: string | null) {
		if (draftPreview) URL.revokeObjectURL(draftPreview);
		draftPreview = url;
	}

	onMount(() => {
		const onMessage = (event: MessageEvent) => {
			const from = peer();
			if (!from || event.source !== from) return;
			handle(event.data as Record<string, unknown> | null);
		};
		if (!fileMode) addEventListener('message', onMessage);
		// Embedded, the agent is already running: ask it to introduce itself.
		if (embed) post({ type: 'ready' });
		return () => {
			removeEventListener('message', onMessage);
			setPreview(null);
		};
	});

	/** A message from the agent (or the file surface). */
	function handle(m: Record<string, unknown> | null) {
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
				title: typeof m.title === 'string' ? m.title.slice(0, 300) : null,
				shot: typeof m.shot === 'number' ? m.shot : null,
				suggestion: null
			};
			setPreview(null);
			draftShotFailed = false;
			selectedId = null;
			queueMicrotask(() => document.getElementById('review-draft')?.focus());
		} else if (
			m.type === 'suggest' &&
			typeof m.path === 'string' &&
			m.anchor &&
			typeof m.before === 'string' &&
			typeof m.after === 'string'
		) {
			if (!canComment) return;
			const shot = typeof m.shot === 'number' ? m.shot : null;
			draft = {
				anchor: m.anchor as ReviewAnchor,
				path: m.path.split('?')[0] || '/',
				title: typeof m.title === 'string' ? m.title.slice(0, 300) : null,
				shot,
				suggestion: { before: m.before.slice(0, 5000), after: m.after.slice(0, 5000) }
			};
			// The screenshot was taken when editing started, so it may be here already.
			const ready = shot !== null ? shots.get(shot) : undefined;
			setPreview(ready ? URL.createObjectURL(ready) : null);
			draftShotFailed = ready === null;
			selectedId = null;
			queueMicrotask(() => document.getElementById('review-draft')?.focus());
		} else if (m.type === 'notext') {
			toast.info('Click on some text to suggest a change to it.');
		} else if (m.type === 'shot' && typeof m.id === 'number') {
			const blob = m.blob instanceof Blob && m.blob.size > 0 ? m.blob : null;
			shots.set(m.id, blob);
			shotWaiters.get(m.id)?.(blob);
			shotWaiters.delete(m.id);
			if (draft?.shot === m.id) {
				if (blob) setPreview(URL.createObjectURL(blob));
				else draftShotFailed = true;
			}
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
	}
	const fromSurface = (m: Record<string, unknown>) => handle({ ...m, source: 'hitchflow-agent' });

	async function pickFiles(list: FileList | null) {
		if (!addFiles || !list?.length) return;
		addingFiles = true;
		try {
			const added = await addFiles([...list]);
			if (added[0]) navigate(added[0].path);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			addingFiles = false;
			if (filePicker) filePicker.value = '';
		}
	}

	async function dropFile() {
		const current = files?.find((f) => f.path === path);
		if (!current || !removeFile) return;
		if (!confirm(`Remove “${current.name}” from the review? Its comments stay, under All pages.`))
			return;
		try {
			await removeFile(current.id);
			const next = files?.find((f) => f.id !== current.id);
			navigate(next?.path ?? '/');
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	function navigate(to: string, thread?: string) {
		const target = to.startsWith('/') ? to : `/${to}`;
		loading = true;
		if (fileMode) {
			filePath = target;
			return;
		}
		if (embed) {
			// The site itself navigates (this panel reloads with it, opening the thread).
			post({ type: 'navigate', path: target, ...(thread ? { thread } : {}) });
			return;
		}
		const url = base + target;
		// The frame may have moved away from `src` by itself: setting the same value again
		// would be skipped, so navigate it directly.
		if (src === url && frame) frame.src = url;
		else src = url;
	}

	function openThread(thread: CanvasThread) {
		selectedId = thread.id;
		if (thread.pagePath !== path) {
			pendingFocus = thread.id;
			navigate(thread.pagePath, thread.id);
		}
	}

	/** Guests must give a name before their first comment. */
	function nameReady() {
		if (guest && !guest.name.trim()) {
			toast.error('Enter your name first.');
			return false;
		}
		return true;
	}

	function cancelDraft() {
		draft = null;
		draftBody = '';
		draftAttachments = [];
		draftMentions = [];
		setPreview(null);
	}

	async function submitDraft() {
		if (!draft || posting || (!draftBody.trim() && !draft.suggestion) || !nameReady()) return;
		posting = true;
		const shotId = draft.shot;
		try {
			const names = new Map(people.map((p) => [p.id, p.name]));
			const result = await create({
				pagePath: draft.path,
				pageTitle: draft.title,
				anchor: $state.snapshot(draft.anchor),
				body: draftBody.trim() || 'Suggested a text change.',
				visibility: draftInternal ? 'internal' : 'public',
				...(draft.suggestion ? { suggestion: $state.snapshot(draft.suggestion) } : {}),
				attachments: draftAttachments.map((a) => a.key),
				mentions: draftMentions.filter((id) => draftBody.includes(`@${names.get(id)}`))
			});
			cancelDraft();
			draftInternal = false;
			askName = false;
			if (result?.id) {
				selectedId = result.id;
				const threadId = result.id;
				if (shotId !== null && uploadShot) {
					void shotFor(shotId)
						.then((blob) => blob && uploadShot(threadId, blob))
						.catch(() => toast.info('The screenshot could not be saved.'));
				}
			}
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			posting = false;
		}
	}
</script>

{#snippet modes()}
	{#if canComment}
		<ToggleGroup.Root
			type="single"
			variant="outline"
			size="sm"
			value={mode}
			onValueChange={(v: string) => {
				if (v) mode = v as Mode;
			}}
			aria-label="Mode"
		>
			<ToggleGroup.Item value="browse" aria-label="Browse">
				<Icon name="MousePointerClickIcon" /> Browse
			</ToggleGroup.Item>
			<ToggleGroup.Item value="comment" aria-label="Comment">
				<Icon name="MessageSquareIcon" /> Comment
			</ToggleGroup.Item>
			{#if !fileMode}
				<ToggleGroup.Item value="edit" aria-label="Edit text">
					<Icon name="TypeIcon" /> Edit text
				</ToggleGroup.Item>
			{/if}
		</ToggleGroup.Root>
	{/if}
{/snippet}

{#snippet modeHint()}
	{#if mode === 'comment'}
		<p class="border-b bg-primary/5 px-3 py-1.5 text-xs text-primary">
			{fileMode
				? 'Click anywhere on the file to leave a comment there.'
				: "Click anything on the page to leave a comment there. Links don't open in comment mode."}
		</p>
	{:else if mode === 'edit'}
		<p class="border-b bg-primary/5 px-3 py-1.5 text-xs text-primary">
			Click any text and type the change you'd like. Enter to finish, Esc to cancel. The page itself
			doesn't change: your edit becomes a suggestion.
		</p>
	{/if}
{/snippet}

<div class={['flex min-h-0 flex-1 flex-col', !embed && 'lg:flex-row']}>
	{#if !embed}
		<!-- Canvas -->
		<div class="flex min-h-[60svh] min-w-0 flex-1 flex-col border-b lg:border-e lg:border-b-0">
			<div class="flex flex-wrap items-center gap-2 border-b p-2">
				{@render modes()}
				{#if fileMode}
					<NativeSelect.Root
						class="h-8 min-w-40 flex-1 text-xs"
						aria-label="File"
						value={path}
						onchange={(e: Event) => navigate(eventValue(e))}
					>
						{#each files ?? [] as f (f.id)}
							<NativeSelect.Option value={f.path}>{f.name}</NativeSelect.Option>
						{/each}
						{#if !files?.some((f) => f.path === path)}
							<NativeSelect.Option value={path}>
								{files?.length ? 'Removed file' : 'No files yet'}
							</NativeSelect.Option>
						{/if}
					</NativeSelect.Root>
					{#if addFiles}
						<input
							bind:this={filePicker}
							type="file"
							class="sr-only"
							multiple
							accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"
							aria-label="Files to add"
							onchange={(e) => pickFiles(e.currentTarget.files)}
						/>
						<Button
							variant="outline"
							size="sm"
							disabled={addingFiles}
							onclick={() => filePicker?.click()}
						>
							<Icon
								name={addingFiles ? 'Loader2Icon' : 'PlusIcon'}
								class={addingFiles ? 'animate-spin' : ''}
							/>
							{addingFiles ? 'Adding…' : 'Add files'}
						</Button>
					{/if}
					{#if removeFile && files?.some((f) => f.path === path)}
						<Button variant="ghost" size="icon-sm" aria-label="Remove this file" onclick={dropFile}>
							<Icon name="Trash2Icon" />
						</Button>
					{/if}
				{:else}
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
				{/if}
			</div>
			{@render modeHint()}
			{@render pageExtra?.(path)}
			<div
				class={[
					'relative flex min-h-0 flex-1 bg-muted/40',
					fileMode ? 'flex-col' : 'justify-center overflow-auto'
				]}
			>
				{#if fileMode}
					<FileSurface bind:this={surface} files={files ?? []} path={filePath} send={fromSurface} />
				{:else}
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
				{/if}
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
	{/if}

	<!-- Threads -->
	<aside
		class={embed ? 'flex min-h-0 w-full flex-1 flex-col' : 'flex w-full shrink-0 flex-col lg:w-96'}
		aria-label="Comments"
	>
		{#if embed && canComment}
			<div class="flex items-center gap-2 border-b p-2">{@render modes()}</div>
			{@render modeHint()}
		{/if}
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
			{#if rounds.length}
				<NativeSelect.Root
					class="h-8 w-auto text-xs"
					aria-label="Round"
					value={String(roundFilter)}
					onchange={(e: Event) =>
						(roundFilter = eventValue(e) === 'all' ? 'all' : Number(eventValue(e)))}
				>
					<NativeSelect.Option value={String(round)}>Round {round}</NativeSelect.Option>
					{#each [...rounds].reverse() as r (r.number)}
						<NativeSelect.Option value={String(r.number)}>
							Round {r.number}{r.name ? `: ${r.name}` : ''}
						</NativeSelect.Option>
					{/each}
					<NativeSelect.Option value="all">All rounds</NativeSelect.Option>
				</NativeSelect.Root>
			{/if}
			<label class="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
				<Checkbox bind:checked={showResolved} aria-label="Show resolved" />
				Resolved
			</label>
		</div>

		<div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
			{#if draft}
				<div
					class="flex flex-col gap-2 border-b bg-primary/5 p-3"
					role="group"
					aria-label="New comment"
				>
					<div class="flex items-center justify-between text-xs text-muted-foreground">
						<span>
							{draft.suggestion ? 'Suggested change on' : 'New comment on'}
							<span class="font-mono">{draft.path}</span>
						</span>
						<Button variant="ghost" size="icon-xs" aria-label="Cancel" onclick={cancelDraft}>
							<Icon name="XIcon" />
						</Button>
					</div>
					{#if draftPreview}
						<img
							src={draftPreview}
							alt="Screenshot to be attached"
							class="max-h-28 w-full rounded-md border object-cover object-top"
						/>
					{:else if draft.shot !== null && uploadShot && !draftShotFailed}
						<p class="flex items-center gap-1 text-xs text-muted-foreground">
							<Icon name="Loader2Icon" class="size-3 animate-spin" /> Taking a screenshot…
						</p>
					{/if}
					{#if draft.suggestion}
						<SuggestionDiff before={draft.suggestion.before} after={draft.suggestion.after} />
					{/if}
					{#if guest && askName}
						{@render guestFields()}
					{/if}
					<CommentComposer
						id="review-draft"
						bind:value={draftBody}
						bind:attachments={draftAttachments}
						bind:mentions={draftMentions}
						placeholder={draft.suggestion
							? 'Add a note (optional)'
							: team
								? 'What should change here? (@ to mention)'
								: 'What should change here?'}
						rows={draft.suggestion ? 2 : 3}
						required={!draft.suggestion}
						{people}
						{upload}
						submit={submitDraft}
					>
						{#snippet footer()}
							{#if team}
								<label class="flex items-center gap-1.5 text-xs">
									<Checkbox bind:checked={draftInternal} />
									Team only
								</label>
							{/if}
							<Button
								size="sm"
								class="ms-auto"
								disabled={posting || (!draftBody.trim() && !draft?.suggestion)}
								onclick={submitDraft}
							>
								{posting ? 'Posting…' : 'Post'}
							</Button>
						{/snippet}
					</CommentComposer>
				</div>
			{/if}

			{#if selected}
				{#key selected.id}
					<ReviewThread
						thread={selected}
						{team}
						{canComment}
						{canDelete}
						{people}
						{labelSuggestions}
						detached={detached.has(selected.id) && selected.pagePath === path}
						nameFields={guest && askName ? guestFields : undefined}
						beforeSend={nameReady}
						{upload}
						reply={async (body: string, internal: boolean, extras: CommentExtras) => {
							await reply(selected.id, body, internal, extras);
							askName = false;
						}}
						update={(patch: ThreadPatch) => update(selected.id, patch)}
						remove={remove ? () => remove(selected.id) : undefined}
						back={() => (selectedId = null)}
						locate={() => openThread(selected)}
						extra={threadExtra}
					/>
				{/key}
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
												STATUS_CLASS[t.status]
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
										{#if scope === 'all'}<span class="truncate font-mono">{pageLabel(t)}</span>{/if}
										{#if t.comments.length > 1}
											<span>
												{t.comments.length - 1}
												{t.comments.length === 2 ? 'reply' : 'replies'}
											</span>
										{/if}
										{#if detached.has(t.id) && t.pagePath === path}
											<span class="text-amber-700 dark:text-amber-400">Element changed</span>
										{/if}
										{#if team && t.assignee}
											<span class="ms-auto truncate">→ {t.assignee.name}</span>
										{/if}
									</span>
									{#if team && (t.labels.length || t.priority === 'high' || t.priority === 'urgent')}
										<span class="flex flex-wrap gap-1">
											{#if t.priority === 'high' || t.priority === 'urgent'}
												<Badge
													variant={t.priority === 'urgent' ? 'destructive' : 'outline'}
													class="text-[0.6rem]"
												>
													{t.priority === 'urgent' ? 'Urgent' : 'High'}
												</Badge>
											{/if}
											{#each t.labels as label (label)}
												<Badge variant="secondary" class="text-[0.6rem]">{label}</Badge>
											{/each}
										</span>
									{/if}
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
