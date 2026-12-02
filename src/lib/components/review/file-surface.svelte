<!--
	The canvas of a `files` review: an image, or a PDF's pages, with comment pins. It stands in for
	the agent that runs inside a website under review and speaks the same messages (it sends hello,
	place, shot, open and detached; it receives mode, pins, focus and ready), so the review canvas
	treats both alike. Pins sit at a fraction of their page, so they stay put at any zoom.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import type { ReviewAnchor, ReviewFile, ThreadStatus } from '#lib/review/types.js';
	import { openPdf, type PDFDocumentProxy } from '#lib/review/pdf.js';

	type Message = Record<string, unknown>;
	interface Pin {
		id: string;
		label: string;
		status: ThreadStatus | 'draft';
		title?: string;
		anchor: ReviewAnchor;
	}

	let {
		files,
		path,
		send
	}: {
		files: ReviewFile[];
		/** The file in view: /file/<id>. */
		path: string;
		/** To the review canvas, as the agent would. */
		send: (message: Message) => void;
	} = $props();

	const MAX_PAGES = 300;
	/** PDF pages are measured in points; at 1.5 a Letter page is about 920px wide. */
	const PDF_SCALE = 1.5;
	const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3];

	let mode = $state<string>('browse');
	let pins = $state.raw<Pin[]>([]);
	let focusId = $state<string | null>(null);
	let zoom = $state<'fit' | number>('fit');
	let avail = $state(0);
	let scroller = $state<HTMLDivElement>();

	const file = $derived(files.find((f) => f.path === path) ?? null);
	const fileId = $derived(file?.id ?? null);
	const isPdf = $derived(file?.type === 'application/pdf');

	/** Natural page sizes: the image in pixels, or each PDF page in points. */
	let pages = $state.raw<{ width: number; height: number }[]>([]);
	let truncated = $state(false);
	let ready = $state(false);
	let failed = $state<string | null>(null);
	let pdf = $state.raw<PDFDocumentProxy | null>(null);
	let seq = 0;

	$effect(() => {
		const id = fileId;
		void path;
		untrack(() => void load(id));
	});
	$effect(() => () => void pdf?.destroy());

	async function load(id: string | null) {
		const n = ++seq;
		ready = false;
		failed = null;
		pages = [];
		truncated = false;
		const previous = pdf;
		pdf = null;
		void previous?.destroy();
		const f = files.find((x) => x.id === id);
		if (f?.type === 'application/pdf') {
			try {
				const doc = await openPdf(f.url);
				const sizes: { width: number; height: number }[] = [];
				for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
					const viewport = (await doc.getPage(i)).getViewport({ scale: 1 });
					sizes.push({ width: viewport.width, height: viewport.height });
				}
				if (n !== seq) return void doc.destroy();
				pdf = doc;
				pages = sizes;
				truncated = doc.numPages > MAX_PAGES;
			} catch {
				if (n !== seq) return;
				failed = 'This PDF could not be opened.';
			}
		} else if (f) {
			const size = await new Promise<{ width: number; height: number } | null>((resolve) => {
				const probe = new Image();
				probe.onload = () => resolve({ width: probe.naturalWidth, height: probe.naturalHeight });
				probe.onerror = () => resolve(null);
				probe.src = f.url;
			});
			if (n !== seq) return;
			if (size) pages = [size];
			else failed = 'This image could not be opened.';
		}
		ready = true;
		hello();
		requestAnimationFrame(() => {
			reportDetached();
			if (focusId) scrollToPin(focusId);
		});
	}

	function hello() {
		send({
			type: 'hello',
			path,
			title: file?.name ?? 'Removed file',
			width: Math.round(avail),
			height: 0
		});
	}

	/** Messages from the canvas. */
	export function receive(m: Message) {
		if (m.type === 'mode' && typeof m.mode === 'string') mode = m.mode;
		else if (m.type === 'pins' && Array.isArray(m.pins)) {
			pins = m.pins as Pin[];
			reportDetached();
		} else if (m.type === 'focus' && typeof m.id === 'string') {
			focusId = m.id;
			scrollToPin(m.id);
		} else if (m.type === 'ready' && ready) hello();
	}

	const pageOf = (anchor: ReviewAnchor) => {
		const match = /^page:(\d+)$/.exec(anchor.selector ?? '');
		return match ? Number(match[1]) : null;
	};
	const pinsOn = (page: number) => pins.filter((p) => pageOf(p.anchor) === page);

	function reportDetached() {
		if (!ready) return;
		const ids = pins
			.filter((p) => {
				const page = pageOf(p.anchor);
				return !page || page > pages.length;
			})
			.map((p) => p.id);
		send({ type: 'detached', ids });
	}

	function scrollToPin(id: string) {
		requestAnimationFrame(() =>
			scroller
				?.querySelector(`[data-pin="${CSS.escape(id)}"]`)
				?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
		);
	}

	const base = (page: { width: number }) => (isPdf ? page.width * PDF_SCALE : page.width);
	function cssWidth(page: { width: number; height: number }) {
		if (zoom === 'fit') return Math.max(120, Math.min(base(page), avail - 48));
		return base(page) * zoom;
	}
	const ratio = $derived(pages[0] ? cssWidth(pages[0]) / base(pages[0]) : 1);
	function step(direction: 1 | -1) {
		const next =
			direction > 0
				? ZOOMS.find((z) => z > ratio + 0.01)
				: [...ZOOMS].reverse().find((z) => z < ratio - 0.01);
		if (next) zoom = next;
	}

	const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
	let shotSeq = 0;

	function place(event: MouseEvent, page: number) {
		if (mode !== 'comment' || !file) return;
		const el = event.currentTarget as HTMLElement;
		const r = el.getBoundingClientRect();
		const x = clamp((event.clientX - r.left) / r.width, 0, 1);
		const y = clamp((event.clientY - r.top) / r.height, 0, 1);
		const size = pages[page - 1];
		const id = ++shotSeq;
		const anchor: ReviewAnchor = {
			selector: `page:${page}`,
			text: null,
			offsetX: x,
			offsetY: y,
			pageX: Math.round(x * size.width),
			pageY: Math.round(y * size.height),
			viewportWidth: Math.round(r.width),
			viewportHeight: Math.round(r.height),
			breakpoint: 'file',
			devicePixelRatio: window.devicePixelRatio || 1,
			userAgent: navigator.userAgent
		};
		send({
			type: 'place',
			anchor,
			path,
			title: pages.length > 1 ? `${file.name} · page ${page}` : file.name,
			shot: id
		});
		void capture(el, x, y, id);
	}

	/** The area around the pin, as the screenshot for the thread. */
	async function capture(pageEl: HTMLElement, x: number, y: number, id: number) {
		try {
			const source = pageEl.querySelector<HTMLCanvasElement | HTMLImageElement>('canvas, img');
			if (!source) throw new Error('Nothing to capture');
			const sw = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
			const sh = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
			if (!sw || !sh) throw new Error('Not drawn yet');
			const px = x * sw;
			const py = y * sh;
			const cw = Math.min(sw, 1600);
			const ch = Math.min(sh, 1000);
			const sx = clamp(px - cw / 2, 0, sw - cw);
			const sy = clamp(py - ch / 2, 0, sh - ch);
			const scale = Math.min(1, 1280 / cw);
			const out = document.createElement('canvas');
			out.width = Math.round(cw * scale);
			out.height = Math.round(ch * scale);
			const ctx = out.getContext('2d');
			if (!ctx) throw new Error('No canvas');
			ctx.fillStyle = '#fff';
			ctx.fillRect(0, 0, out.width, out.height);
			ctx.drawImage(source, sx, sy, cw, ch, 0, 0, out.width, out.height);
			ctx.beginPath();
			ctx.arc((px - sx) * scale, (py - sy) * scale, 9, 0, Math.PI * 2);
			ctx.fillStyle = 'rgba(225,29,72,.92)';
			ctx.fill();
			ctx.lineWidth = 3;
			ctx.strokeStyle = '#fff';
			ctx.stroke();
			const blob = await new Promise<Blob | null>((resolve) =>
				out.toBlob(resolve, 'image/jpeg', 0.85)
			);
			send(blob ? { type: 'shot', id, blob } : { type: 'shot', id, error: 'empty' });
		} catch (e) {
			send({ type: 'shot', id, error: e instanceof Error ? e.message : String(e) });
		}
	}

	/** Draws a PDF page when it comes near the screen, again when the zoom changes. */
	function pdfPage(
		canvas: HTMLCanvasElement,
		params: { doc: PDFDocumentProxy; page: number; width: number }
	) {
		let current = params;
		let visible = false;
		let drawn = '';
		let task: { cancel(): void; promise: Promise<void> } | null = null;
		const io = new IntersectionObserver(
			(entries) => {
				visible = entries.some((e) => e.isIntersecting);
				void draw();
			},
			{ rootMargin: '800px 0px' }
		);
		io.observe(canvas);
		async function draw() {
			const key = `${current.page}:${Math.round(current.width)}`;
			if (!visible || drawn === key) return;
			drawn = key;
			task?.cancel();
			const page = await current.doc.getPage(current.page);
			if (drawn !== key) return;
			const natural = page.getViewport({ scale: 1 });
			const dpr = Math.min(2, window.devicePixelRatio || 1);
			const viewport = page.getViewport({ scale: (current.width / natural.width) * dpr });
			canvas.width = Math.floor(viewport.width);
			canvas.height = Math.floor(viewport.height);
			task = page.render({ canvas, viewport });
			await task.promise.catch(() => {});
		}
		return {
			update(next: typeof params) {
				current = next;
				void draw();
			},
			destroy() {
				io.disconnect();
				task?.cancel();
			}
		};
	}
</script>

<div class="relative flex min-h-0 flex-1 flex-col">
	<div class="min-h-0 flex-1 overflow-auto" bind:this={scroller} bind:clientWidth={avail}>
		{#if files.length === 0}
			<div class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
				<Icon name="ImageIcon" class="size-8 text-muted-foreground" />
				<p class="text-sm text-muted-foreground">No files in this review yet.</p>
			</div>
		{:else if !file}
			<div class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
				<Icon name="FileTextIcon" class="size-8 text-muted-foreground" />
				<p class="text-sm text-muted-foreground">This file was removed from the review.</p>
			</div>
		{:else if failed}
			<p class="p-8 text-center text-sm text-destructive">{failed}</p>
		{:else if ready}
			<div class="flex w-max min-w-full flex-col items-center gap-4 p-6">
				{#each pages as size, i (i)}
					{@const width = cssWidth(size)}
					<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
					<div
						class={['relative bg-white shadow-md', mode === 'comment' && 'cursor-crosshair']}
						style:width="{width}px"
						style:height="{(width * size.height) / size.width}px"
						data-page={i + 1}
						onclick={(e) => place(e, i + 1)}
					>
						{#if isPdf && pdf}
							<div role="img" aria-label="{file.name}, page {i + 1}" class="size-full">
								<canvas class="block size-full" use:pdfPage={{ doc: pdf, page: i + 1, width }}
								></canvas>
							</div>
						{:else}
							<img
								src={file.url}
								alt={file.name}
								class="block size-full select-none"
								draggable="false"
							/>
						{/if}
						{#each pinsOn(i + 1) as pin (pin.id)}
							<button
								type="button"
								data-pin={pin.id}
								class={['hf-pin', pin.status, pin.id === focusId && 'focus']}
								style:left="{pin.anchor.offsetX * 100}%"
								style:top="{pin.anchor.offsetY * 100}%"
								title={pin.title}
								aria-label={pin.id === 'draft' ? 'New comment' : `Comment ${pin.label}`}
								onclick={(e) => {
									e.stopPropagation();
									if (pin.id !== 'draft') send({ type: 'open', id: pin.id });
								}}
							>
								{pin.label}
							</button>
						{/each}
					</div>
				{/each}
				{#if truncated}
					<p class="text-xs text-muted-foreground">Only the first {MAX_PAGES} pages are shown.</p>
				{/if}
			</div>
		{/if}
	</div>
	{#if file && ready && !failed}
		<div
			class="absolute end-3 bottom-3 flex items-center gap-0.5 rounded-lg border bg-background/95 p-0.5 shadow-sm"
			role="group"
			aria-label="Zoom"
		>
			<Button variant="ghost" size="icon-xs" aria-label="Zoom out" onclick={() => step(-1)}>
				<Icon name="MinusIcon" />
			</Button>
			<span class="w-11 text-center text-xs tabular-nums">{Math.round(ratio * 100)}%</span>
			<Button variant="ghost" size="icon-xs" aria-label="Zoom in" onclick={() => step(1)}>
				<Icon name="PlusIcon" />
			</Button>
			<Button
				variant={zoom === 'fit' ? 'secondary' : 'ghost'}
				size="xs"
				onclick={() => (zoom = 'fit')}
			>
				Fit
			</Button>
		</div>
	{/if}
</div>

<style>
	.hf-pin {
		position: absolute;
		transform: translate(-50%, -100%);
		min-width: 26px;
		height: 26px;
		padding: 0 7px;
		border-radius: 13px 13px 13px 2px;
		border: 2px solid #fff;
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
		font:
			600 12px/22px system-ui,
			sans-serif;
		color: #fff;
		text-align: center;
		cursor: pointer;
	}
	.hf-pin.open {
		background: #e11d48;
	}
	.hf-pin.in_progress {
		background: #d97706;
	}
	.hf-pin.resolved {
		background: #16a34a;
		opacity: 0.75;
	}
	.hf-pin.draft {
		background: #2563eb;
	}
	.hf-pin.focus {
		outline: 3px solid #2563eb;
		outline-offset: 2px;
	}
</style>
