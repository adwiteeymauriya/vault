<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useRoute } from "vue-router";
import { FocusLayout } from "~/layouts";
import { DbAlert } from "~/components/ui";
import { CheckIcon } from "~/assets/icons";
import { SSO_REAUTH_CHANNEL } from "~/composable/reauthentication";
import { ssoErrorMessage } from "~/utils/sso";

/**
 * SsoConfirmed — where the provider sends the confirmation tab back.
 * Notifies the original tab over BroadcastChannel and closes itself on success.
 */
const route = useRoute();
const error = computed(() => ssoErrorMessage(route.query.sso_error));

onMounted(() => {
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(SSO_REAUTH_CHANNEL);
    const reason =
      typeof route.query.sso_error === "string" ? route.query.sso_error : null;
    channel.postMessage({ ok: !error.value, reason });
    channel.close();
  }
  // Browsers only let a script close a tab that a script opened.
  if (!error.value && window.opener) {
    setTimeout(() => window.close(), 600);
  }
});
</script>

<template>
  <FocusLayout>
    <div v-if="error" class="flex flex-col gap-5">
      <h1 class="text-2xl font-semibold text-ink-strong">Not confirmed</h1>
      <DbAlert>{{ error }}</DbAlert>
      <p class="text-sm text-ink-muted">
        Close this tab and try again from Vault.
      </p>
    </div>
    <div v-else class="flex flex-col items-center gap-5 text-center">
      <div
        class="flex h-14 w-14 items-center justify-center rounded-control bg-ok/15 text-ok">
        <CheckIcon class="h-7 w-7" />
      </div>
      <div class="flex flex-col gap-2">
        <h1 class="text-2xl font-semibold text-ink-strong">Confirmed</h1>
        <p class="text-sm text-ink-muted">
          This tab closes on its own. If it doesn't, close it and go back to
          Vault.
        </p>
      </div>
    </div>
  </FocusLayout>
</template>
