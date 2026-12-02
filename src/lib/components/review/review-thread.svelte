<script lang="ts">
	import type { Snippet } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDate, formatDateTime, timeAgo } from '#lib/time.js';
	import {
		PRIORITY_LABEL,
		STATUS_CLASS,
		STATUS_LABEL,
		pageLabel,
		type CanvasThread,
		type CommentExtras,
		type ReviewAttachment,
		type ReviewPerson,
		type ThreadPatch,
		type ThreadStatus
	} from '#lib/review/types.js';
	import CommentBody from './comment-body.svelte';
	import CommentComposer from './comment-composer.svelte';
	import ThreadTriage from './thread-triage.svelte';
	import SuggestionDiff from './suggestion-diff.svelte';

	let {
		thread,
		team,
		canComment,
		canDelete = false,
		people = [],
		labelSuggestions = [],
		detached = false,
		nameFields,
		beforeSend,
		upload,
		reply,
		update,
		remove,
		back,
		locate,
		extra
	}: {
		thread: CanvasThread;
		team: boolean;
		canComment: boolean;
		canDelete?: boolean;
		people?: ReviewPerson[];
		labelSuggestions?: string[];
		/** The pin's element is gone from the page. */
		detached?: boolean;
		/** Guests: name and email fields, shown before their first post. */
		nameFields?: Snippet;
		/** Return false to stop a reply (e.g. a guest's name is missing). */
		beforeSend?: () => boolean;
		upload?: (file: File) => Promise<ReviewAttachment>;
		reply: (body: string, internal: boolean, extras: CommentExtras) => Promise<unknown>;
		update: (patch: ThreadPatch) => Promise<unknown>;
		remove?: () => Promise<unknown>;
		back: () => void;
		/** Show the thread's page and pin. */
		locate: () => void;
		/** More, from the page using the canvas (e.g. applying a suggestion to the CMS). */
		extra?: Snippet<[CanvasThread]>;
	} = $props();

	let body = $state('');
	let internal = $state(false);
	let attachments = $state<ReviewAttachment[]>([]);
	let mentions = $state<string[]>([]);
	let sending = $state(false);

	const overdue = $derived(
		!!thread.dueAt && thread.status !== 'resolved' && new Date(thread.dueAt).getTime() < Date.now()
	);

	async function send() {
		if (sending || !body.trim()) return;
		if (beforeSend && !beforeSend()) return;
		sending = true;
		try {
			const names = new Map(people.map((p) => [p.id, p.name]));
			await reply(body, internal, {
				attachments: attachments.map((a) => a.key),
				// Only mentions still in the text.
				mentions: mentions.filter((id) => body.includes(`@${names.get(id)}`))
			});
			body = '';
			internal = false;
			attachments = [];
			mentions = [];
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			sending = false;
		}
	}

	async function run(action: () => Promise<unknown>) {
		try {
			await action();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	const setStatus = (status: ThreadStatus) => run(() => update({ status }));
</script>

<section class="flex flex-col gap-3 border-b p-3" aria-label={`Comment #${thread.number}`}>
	<div class="flex items-center gap-2">
		<Button variant="ghost" size="icon-xs" aria-label="Back to all comments" onclick={back}>
			<Icon name="ChevronLeftIcon" />
		</Button>
		<span class="text-sm font-medium">#{thread.number}</span>
		<span class={['rounded px-1.5 py-0.5 text-[0.65rem]', STATUS_CLASS[thread.status]]}>
			{STATUS_LABEL[thread.status]}
		</span>
		{#if thread.visibility === 'internal'}
			<Badge variant="outline" class="text-[0.65rem]">Team only</Badge>
		{/if}
		{#if team && thread.priority !== 'none'}
			<Badge
				variant={thread.priority === 'urgent' ? 'destructive' : 'outline'}
				class="text-[0.65rem]"
			>
				{PRIORITY_LABEL[thread.priority]}
			</Badge>
		{/if}
	</div>
	<button
		type="button"
		class="truncate text-start font-mono text-xs text-muted-foreground hover:underline"
		onclick={locate}
	>
		{pageLabel(thread)}{thread.anchor.breakpoint === 'file'
			? ''
			: ` · ${thread.anchor.breakpoint}`}{thread.round > 1 ? ` · round ${thread.round}` : ''}
	</button>
	{#if detached}
		<p class="text-xs text-amber-700 dark:text-amber-400">
			The element this was left on has changed or moved. The pin shows where it was.
		</p>
	{/if}
	{#if thread.screenshotUrl}
		<a
			href={thread.screenshotUrl}
			target="_blank"
			rel="noopener"
			class="block overflow-hidden rounded-md border"
			aria-label="Open the screenshot"
		>
			<img
				src={thread.screenshotUrl}
				alt={`What the page looked like when #${thread.number} was pinned`}
				class="max-h-48 w-full object-cover object-top"
				loading="lazy"
			/>
		</a>
	{/if}
	{#if thread.suggestion}
		<div class="flex flex-col gap-1.5">
			<span class="text-xs font-medium text-muted-foreground">Suggested change</span>
			<SuggestionDiff before={thread.suggestion.before} after={thread.suggestion.after} />
			{#if thread.suggestion.outcome}
				<p class="text-xs text-muted-foreground">
					{thread.suggestion.outcome === 'applied'
						? 'Applied to the CMS'
						: thread.suggestion.outcome === 'draft'
							? 'Saved as a CMS draft'
							: 'Sent for approval'}
					by {thread.suggestion.appliedBy}{thread.suggestion.appliedAt
						? `, ${timeAgo(thread.suggestion.appliedAt)}`
						: ''}.
				</p>
			{/if}
		</div>
	{/if}
	{@render extra?.(thread)}
	{#if team}
		<ThreadTriage
			{thread}
			{people}
			{labelSuggestions}
			update={(patch: ThreadPatch) => void run(() => update(patch))}
		/>
		{#if thread.dueAt}
			<p class={['text-xs', overdue ? 'text-destructive' : 'text-muted-foreground']}>
				Due {formatDate(thread.dueAt)}{overdue ? ' (overdue)' : ''}
			</p>
		{/if}
	{/if}
	<ol class="flex flex-col gap-3">
		{#each thread.comments as c (c.id)}
			<li class={['flex flex-col gap-1', c.internal && 'rounded-md bg-amber-500/10 p-2']}>
				<div class="flex items-center gap-2 text-xs">
					<span class="font-medium">{c.author}</span>
					{#if c.guest}<Badge variant="secondary" class="text-[0.6rem]">Guest</Badge>{/if}
					{#if c.internal}<Badge variant="outline" class="text-[0.6rem]">Team note</Badge>{/if}
					<time
						class="text-muted-foreground"
						datetime={c.createdAt}
						title={formatDateTime(c.createdAt)}
					>
						{timeAgo(c.createdAt)}
					</time>
				</div>
				<CommentBody comment={c} {people} />
			</li>
		{/each}
	</ol>
	{#if canComment}
		{@render nameFields?.()}
		<CommentComposer
			bind:value={body}
			bind:attachments
			bind:mentions
			placeholder={team ? 'Reply… (@ to mention)' : 'Reply…'}
			{people}
			{upload}
			submit={send}
		>
			{#snippet footer()}
				{#if team}
					<label class="flex items-center gap-1.5 text-xs">
						<Checkbox bind:checked={internal} />
						Team note
					</label>
				{/if}
				<Button size="sm" class="ms-auto" disabled={sending || !body.trim()} onclick={send}>
					Reply
				</Button>
			{/snippet}
		</CommentComposer>
		<div class="flex flex-wrap gap-2">
			{#if thread.status === 'resolved'}
				<Button size="sm" variant="outline" onclick={() => setStatus('open')}>Reopen</Button>
			{:else}
				<Button size="sm" variant="outline" onclick={() => setStatus('resolved')}>
					<Icon name="CheckIcon" /> Resolve
				</Button>
				{#if team && thread.status === 'open'}
					<Button size="sm" variant="ghost" onclick={() => setStatus('in_progress')}>
						In progress
					</Button>
				{/if}
			{/if}
			{#if team}
				<Button
					size="sm"
					variant="ghost"
					onclick={() =>
						run(() =>
							update({ visibility: thread.visibility === 'internal' ? 'public' : 'internal' })
						)}
				>
					<Icon name={thread.visibility === 'internal' ? 'EyeIcon' : 'EyeOffIcon'} />
					{thread.visibility === 'internal' ? 'Show to guests' : 'Hide from guests'}
				</Button>
			{/if}
			{#if canDelete && remove}
				<Button
					size="sm"
					variant="ghost"
					class="text-destructive"
					onclick={() => {
						if (confirm(`Delete comment #${thread.number} and its replies?`)) {
							back();
							void run(remove);
						}
					}}
				>
					<Icon name="Trash2Icon" /> Delete
				</Button>
			{/if}
		</div>
	{/if}
</section>
