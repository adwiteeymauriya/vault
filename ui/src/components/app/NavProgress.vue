<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { AlertTriangleIcon } from "~/assets/icons";
import { DbButton, DbModal } from "~/components/ui";
import { failedPath, showProgress } from "~/navigation/progress";

/**
 * NavProgress — what the console shows while it moves between pages.
 *
 * A thin bar along the top of the window while the next page loads, and a
 * dialog when that page couldn't be loaded. It sits outside the pages in
 * `App.vue`, so it also shows on the blank screen of a cold start.
 */

const router = useRouter();

/**
 * Whether no page has opened yet: the one that failed was the first. Then
 * closing the dialog would leave an empty window, so only Try again shows.
 */
const nothingOpen = computed(
  () => router.currentRoute.value.matched.length === 0,
);

/**
 * Opens the page again with a full load. A plain router retry isn't
 * enough: a browser may keep the failed download for the rest of the tab
 * and fail again without asking the server.
 */
function retry(): void {
  const path = failedPath.value;
  failedPath.value = null;
  if (path) window.location.assign(path);
}

function dismiss(): void {
  failedPath.value = null;
}
</script>

<template>
  <div
    v-if="showProgress"
    class="nav-progress pointer-events-none fixed inset-x-0 top-0 z-[80] h-0.5"
    role="progressbar"
    aria-label="Loading page"
    data-testid="nav-progress">
    <span class="nav-progress-fill block h-full bg-accent" />
  </div>

  <DbModal
    :open="failedPath !== null"
    title="This page didn't load"
    size="sm"
    :persistent="nothingOpen"
    @close="dismiss">
    <div class="flex flex-col gap-4">
      <div class="flex items-start gap-3">
        <div
          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-warn/30 bg-warn/10 text-warn">
          <AlertTriangleIcon class="h-4 w-4" />
        </div>
        <p class="text-sm text-ink">
          Vault couldn't download this page. Check your connection and try
          again.
        </p>
      </div>
      <div class="flex justify-end gap-2">
        <DbButton v-if="!nothingOpen" variant="ghost" @click="dismiss">
          Close
        </DbButton>
        <DbButton variant="primary" autofocus @click="retry">
          Try again
        </DbButton>
      </div>
    </div>
  </DbModal>
</template>

<style scoped>
/* The fill creeps toward 85% and slows as it goes, so a long wait still
   looks alive without claiming to be nearly done. */
.nav-progress-fill {
  width: 85%;
  animation: nav-progress-grow 8s cubic-bezier(0.1, 0.7, 0.2, 1) both;
  box-shadow: 0 0 8px var(--color-accent);
}

@keyframes nav-progress-grow {
  from {
    width: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nav-progress-fill {
    animation: none;
    opacity: 0.7;
  }
}
</style>
