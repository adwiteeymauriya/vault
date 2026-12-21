<script setup lang="ts">
import { computed } from "vue";
import { BookIcon, VaultIcon } from "~/assets/icons";
import AuthArtwork from "~/layouts/artwork/AuthArtwork.vue";
import { DOCS_URL } from "~/utils/docs";
import { formatHosting } from "~/utils/format";

/**
 * AuthLayout — split screen for sign in, setup and CLI approval.
 *
 * Left: the logo, the form slot in the middle and the footer at the
 * bottom. The footer always ends with where the server runs and its
 * version, with Vault linking to its project repository; a page can put its own
 * note before that in the `footer` slot. Right: the turning dial, the
 * Documentation link and an `aside` slot that defaults to the headline.
 * A page's own aside fills the panel above the dial. The right side drops
 * below `lg`.
 */
const props = defineProps<{
  /** The server's own version, once it answers. Defaults to this build's. */
  version?: string;
}>();

const SITE_URL = "https://github.com/adwiteeymauriya/vault";

/** `Secure cloud` or `Self-hosted`. */
const hosting = formatHosting(window.location.hostname);
const shownVersion = computed(() => props.version || __APP_VERSION__);
</script>

<template>
  <div
    class="flex min-h-svh bg-canvas lg:bg-[linear-gradient(to_right,var(--color-panel),color-mix(in_srgb,var(--color-canvas),black_28%)_75%)]">
    <div
      class="flex min-h-svh w-full flex-col px-6 py-8 sm:px-12 sm:py-10 lg:w-[572px] lg:shrink-0 lg:border-r lg:border-line-soft lg:px-16"
      data-testid="auth-form-column">
      <div class="mx-auto flex w-full max-w-[432px] flex-1 flex-col">
        <div class="flex items-center gap-2">
          <VaultIcon class="h-6 w-6 shrink-0" />
          <span class="text-[15px] font-semibold text-ink-strong">Vault</span>
        </div>

        <main class="flex flex-1 items-center py-10">
          <div class="w-full">
            <slot />
          </div>
        </main>

        <footer
          class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px] text-ink-muted"
          data-testid="auth-footer">
          <slot name="footer" />
          <span class="ml-auto" data-testid="auth-version">
            {{ hosting }},
            <a
              :href="SITE_URL"
              class="underline-offset-4 hover:text-ink-strong hover:underline"
              data-testid="auth-site-link"
              >Vault</a
            >
            {{ shownVersion }}
          </span>
        </footer>
      </div>
    </div>

    <aside
      class="relative hidden h-svh min-w-0 flex-1 overflow-hidden lg:sticky lg:top-0 lg:flex">
      <!-- Dimmed behind a page's own aside, so its text stays easy to read. -->
      <div
        class="absolute inset-0"
        :class="$slots.aside ? 'opacity-40' : ''"
        data-testid="auth-artwork-layer">
        <AuthArtwork />
      </div>

      <a
        :href="DOCS_URL"
        target="_blank"
        rel="noopener"
        class="absolute right-8 top-9 z-20 inline-flex h-8 items-center gap-2 rounded-control border border-line bg-canvas/60 px-3 text-[13px] font-medium text-ink backdrop-blur-sm transition-colors hover:border-line-strong hover:text-ink-strong"
        data-testid="docs-link">
        <BookIcon class="h-3.5 w-3.5" />
        Documentation
      </a>

      <!-- A page's own aside fills the panel over the dial. -->
      <slot name="aside">
        <div
          class="relative z-10 flex flex-1 items-center justify-center px-10 pb-16 xl:px-20">
          <div class="max-w-xl" data-testid="auth-headline">
            <p
              class="font-mono text-xs font-medium uppercase tracking-[0.14em] text-brand-mark">
              Vault
            </p>
            <h2
              class="mt-4 text-3xl font-normal leading-tight tracking-tight text-ink-strong xl:text-4xl">
              Your secrets,
              <mark
                class="rounded-[3px] bg-brand-mark px-1.5 text-canvas [box-decoration-break:clone]"
                >Your control</mark
              ><br />
              For developers and their agents
            </h2>
            <p class="mt-5 text-[15px] text-ink-muted">
              Store, organize, and share secrets from a server you control.
            </p>
          </div>
        </div>
      </slot>
    </aside>
  </div>
</template>
