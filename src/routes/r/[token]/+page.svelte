<script lang="ts">
	import { page } from '$app/state';
	import GuestReview from '#lib/components/review/guest-review.svelte';
</script>

{#key page.params.token}
	<GuestReview token={page.params.token!} />
{/key}
