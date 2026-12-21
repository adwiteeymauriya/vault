<script setup lang="ts">
import { computed, ref } from "vue";
import { DashboardLayout } from "~/layouts";
import PageHeader from "~/components/app/PageHeader.vue";
import { DbButton } from "~/components/ui";
import { useAuthStore } from "~/stores/auth.store";
import { copyText } from "~/utils/clipboard";

const auth = useAuthStore();
const endpoint = new URL("/api/v1/mcp", window.location.origin).href;
const client = ref<"codex" | "generic">("codex");
const status = ref("");
const config = computed(() =>
  client.value === "codex"
    ? `[mcp_servers.vault]\nurl = "${endpoint}"\nbearer_token_env_var = "VAULT_MCP_TOKEN"`
    : `Transport: Streamable HTTP\nURL: ${endpoint}\nAuthorization: Bearer <VAULT_PERSONAL_TOKEN>`,
);

async function copy(text: string, label: string) {
  status.value = (await copyText(text))
    ? `${label} copied.`
    : `Select and copy the ${label.toLowerCase()}.`;
}
</script>

<template>
  <DashboardLayout>
    <div class="page-width flex flex-col gap-5 py-6 lg:py-8">
      <PageHeader
        title="MCP setup"
        subtitle="Connect an MCP client to Vault over Streamable HTTP." />
      <div
        class="grid items-start gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section
          class="flex flex-col gap-4 rounded-card border border-line bg-panel p-5 sm:p-6"
          aria-label="MCP connection">
          <h2 class="text-base font-semibold text-ink-strong">
            1. Create a scoped token
          </h2>
          <p class="text-sm text-ink-muted">
            Choose Metadata access to look up keys and open signed-in links.
            Creating public links through MCP requires Write access to the
            collection.
          </p>
          <RouterLink
            v-if="auth.session?.tokenScope === 'data' && !auth.isRoot"
            :to="{ name: 'account-tokens' }"
            class="self-start text-sm font-semibold text-accent-strong hover:underline"
            >Open Personal tokens</RouterLink
          >
          <RouterLink
            v-if="auth.can('agents.view', 'agents.view_all')"
            :to="{ name: 'agents' }"
            class="self-start text-sm font-semibold text-accent-strong hover:underline"
            >Open AI agents</RouterLink
          >
          <p v-if="auth.isRoot" class="text-sm text-ink-muted">
            Root uses scoped AI agent tokens for MCP.
          </p>
          <p class="text-sm text-ink-muted">
            Use the smallest project or environment scope, and grant access to
            any nested folders the token needs.
          </p>
          <div class="border-t border-line pt-4">
            <h3 class="text-sm font-semibold text-ink-strong">Server URL</h3>
            <p class="my-2 break-all font-mono text-sm">{{ endpoint }}</p>
            <DbButton size="sm" @click="copy(endpoint, 'Server URL')"
              >Copy server URL</DbButton
            >
          </div>
        </section>
        <section
          class="flex flex-col gap-4 rounded-card border border-line bg-panel p-5 sm:p-6"
          aria-label="Client configuration">
          <h2 class="text-base font-semibold text-ink-strong">
            2. Configure your client
          </h2>
          <label class="grid gap-1.5 text-sm">
            <span class="font-medium text-ink-strong">MCP client</span>
            <select
              v-model="client"
              class="rounded-control border border-line bg-canvas px-3 py-2 text-ink-strong">
              <option value="codex">Codex</option>
              <option value="generic">Other Streamable HTTP clients</option>
            </select>
          </label>
          <p v-if="client === 'codex'" class="text-sm text-ink-muted">
            Put this in <code>~/.codex/config.toml</code>. Set
            <code>VAULT_MCP_TOKEN</code> in the process that launches Codex
            using your token, then restart Codex.
          </p>
          <p v-else class="text-sm text-ink-muted">
            Add the server URL and set the Authorization header in your client's
            credential settings.
          </p>
          <pre
            class="overflow-x-auto rounded-control border border-line bg-canvas p-4 text-sm text-ink-strong"
            >{{ config }}</pre>
          <DbButton
            class="self-start"
            variant="primary"
            @click="copy(config, 'Configuration')"
            >Copy configuration</DbButton
          >
          <p v-if="status" class="text-sm text-ink-strong" role="status">
            {{ status }}
          </p>
        </section>
      </div>
    </div>
  </DashboardLayout>
</template>
