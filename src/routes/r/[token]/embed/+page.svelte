<script lang="ts">
	// The comments panel the review embed script docks on the live site (in an iframe).
	import { page } from '$app/state';
	import GuestReview from '#lib/components/review/guest-review.svelte';
</script>

{#key page.params.token}
	<GuestReview
		token={page.params.token!}
		embed
		initialThread={page.url.searchParams.get('thread')}
		startOpen={page.url.searchParams.get('open') !== '0'}
	/>
{/key}
