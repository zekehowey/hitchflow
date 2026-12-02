<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import BrandLogo from '#lib/components/brand-logo.svelte';
	import ReviewCanvas from '#lib/components/review/review-canvas.svelte';
	import type { CommentExtras, NewThread, ThreadPatch } from '#lib/review/types.js';
	import { uploadAttachment, uploadScreenshot } from '#lib/review/upload.js';
	import { errorMessage } from '#lib/errors.js';
	import { RealtimeConnection, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		guestCreateThread,
		guestReply,
		guestSetStatus,
		guestThreads,
		openLink
	} from '#lib/remote/review.remote.js';

	type Opened = Awaited<ReturnType<typeof openLink>>;

	const token = page.params.token!;
	const SESSION_KEY = `hitchflow:review:${token}`;
	const GUEST_KEY = 'hitchflow:review-guest';

	let phase = $state<'opening' | 'password' | 'ready' | 'error'>('opening');
	let problem = $state('');
	let opened = $state<Opened | null>(null);
	let password = $state('');
	let checking = $state(false);
	let guest = $state({ name: '', email: '' });

	const read = (storage: () => Storage, key: string) => {
		try {
			return storage().getItem(key);
		} catch {
			return null;
		}
	};
	const write = (storage: () => Storage, key: string, value: string | null) => {
		try {
			if (value === null) storage().removeItem(key);
			else storage().setItem(key, value);
		} catch {
			// Private mode: nothing is remembered, which is fine.
		}
	};

	/** The canvas token's expiry, from its (signed) claims. */
	function expiresAt(canvasToken: string) {
		try {
			const body = canvasToken.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
			return (JSON.parse(atob(body)) as { e: number }).e * 1000;
		} catch {
			return 0;
		}
	}

	async function open(withPassword?: string) {
		checking = true;
		try {
			const result = await openLink({ token, password: withPassword });
			opened = result;
			write(() => sessionStorage, SESSION_KEY, JSON.stringify(result));
			phase = 'ready';
		} catch (e) {
			const message = errorMessage(e);
			if (message === 'password') {
				phase = 'password';
			} else if (phase === 'password' && message.includes('password')) {
				problem = message;
			} else {
				problem = message;
				phase = phase === 'password' ? 'password' : 'error';
			}
		} finally {
			checking = false;
		}
	}

	onMount(() => {
		const savedGuest = read(() => localStorage, GUEST_KEY);
		if (savedGuest) {
			try {
				guest = { name: '', email: '', ...(JSON.parse(savedGuest) as object) };
			} catch {
				// ignore
			}
		}
		const saved = read(() => sessionStorage, SESSION_KEY);
		if (saved) {
			try {
				const result = JSON.parse(saved) as Opened;
				if (expiresAt(result.canvas.token) - Date.now() > 10 * 60_000) {
					opened = result;
					phase = 'ready';
					return;
				}
			} catch {
				// fall through and open again
			}
		}
		void open();
	});

	// Remember the guest's name for their next comment and next visit.
	$effect(() => {
		const { name, email } = guest;
		if (name.trim()) write(() => localStorage, GUEST_KEY, JSON.stringify({ name, email }));
	});

	const auth = $derived(opened ? { token, canvas: opened.canvas.token } : null);
	const threads = $derived(auth ? guestThreads(auth) : null);

	// A stale session (the link was changed or the token expired): open the link again.
	$effect(() => {
		if (threads?.error && errorMessage(threads.error).includes('expired')) {
			write(() => sessionStorage, SESSION_KEY, null);
			opened = null;
			phase = 'opening';
			void open();
		}
	});

	let hub = $state<RealtimeConnection | null>(null);
	$effect(() => {
		if (!opened) return;
		const conn = new RealtimeConnection(`review:${opened.project.id}`, () => {}, {
			canvas: opened.canvas.token,
			guest: untrack(() => guest.name.trim()) || 'Guest'
		});
		hub = conn;
		return () => conn.close();
	});
	live(
		() => hub,
		() => (opened ? [topics.reviewThreads(opened.project.id)] : []),
		() => threads?.refresh()
	);

	const who = () => ({ name: guest.name.trim(), email: guest.email.trim() || null });
	const create = (input: NewThread) =>
		guestCreateThread({
			...auth!,
			...who(),
			pagePath: input.pagePath,
			pageTitle: input.pageTitle,
			anchor: input.anchor,
			body: input.body,
			attachments: input.attachments,
			suggestion: input.suggestion
		});
	const reply = (threadId: string, body: string, _internal: boolean, extras: CommentExtras) =>
		guestReply({ ...auth!, ...who(), threadId, body, attachments: extras.attachments });
	const update = async (threadId: string, patch: ThreadPatch) => {
		if (patch.status)
			await guestSetStatus({
				...auth!,
				threadId,
				status: patch.status === 'resolved' ? 'resolved' : 'open'
			});
	};
	const uploadAuth = () => ({
		projectId: opened!.project.id,
		token,
		canvas: opened!.canvas.token
	});
	const upload = (file: File) => uploadAttachment(uploadAuth(), file);
	const uploadShot = (threadId: string, image: Blob) =>
		uploadScreenshot(uploadAuth(), threadId, image);
</script>

<svelte:head>
	<title>{opened ? `${opened.project.name} · Review` : 'Review'}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#if phase === 'ready' && opened && auth}
	<div class="flex h-svh flex-col">
		<header class="flex h-12 shrink-0 items-center gap-3 border-b px-4">
			<BrandLogo />
			<span class="truncate text-sm font-medium">{opened.project.name}</span>
			<span class="ms-auto truncate text-xs text-muted-foreground">
				{#if !opened.canComment}
					{opened.paused ? 'Commenting is paused' : 'View only'}
				{:else if guest.name.trim()}
					Commenting as {guest.name}
					<button type="button" class="underline" onclick={() => (guest.name = '')}>change</button>
				{:else}
					Click <strong>Comment</strong>, then anything on the page
				{/if}
			</span>
		</header>
		<ReviewCanvas
			canvas={opened.canvas}
			threads={threads?.current}
			threadsError={threads?.error}
			team={false}
			canComment={opened.canComment}
			round={opened.round ?? 1}
			bind:guest
			{upload}
			{uploadShot}
			{create}
			{reply}
			{update}
		/>
	</div>
{:else}
	<div class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-6">
		<BrandLogo class="text-lg" />
		<div class="w-full max-w-sm">
			{#if phase === 'opening'}
				<Skeleton class="h-40 w-full" />
			{:else if phase === 'password'}
				<Card.Root>
					<Card.Header>
						<Card.Title>This review is protected</Card.Title>
						<Card.Description>Enter the password you were given.</Card.Description>
					</Card.Header>
					<Card.Content>
						<form
							onsubmit={(e) => {
								e.preventDefault();
								problem = '';
								void open(password);
							}}
						>
							<Field.Group>
								<Field.Field>
									<Field.Label for="review-password">Password</Field.Label>
									<Input
										id="review-password"
										type="password"
										bind:value={password}
										autocomplete="current-password"
										required
									/>
									{#if problem}<Field.Error>{problem}</Field.Error>{/if}
								</Field.Field>
								<Button type="submit" disabled={checking || !password}>
									{checking ? 'Checking…' : 'Open review'}
								</Button>
							</Field.Group>
						</form>
					</Card.Content>
				</Card.Root>
			{:else}
				<Card.Root>
					<Card.Header>
						<Card.Title>This review can't be opened</Card.Title>
						<Card.Description>{problem || 'The link may have been turned off.'}</Card.Description>
					</Card.Header>
				</Card.Root>
			{/if}
		</div>
	</div>
{/if}
