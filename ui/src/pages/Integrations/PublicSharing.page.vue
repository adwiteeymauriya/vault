<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { DashboardLayout } from "~/layouts";
import PageHeader from "~/components/app/PageHeader.vue";
import { DbButton } from "~/components/ui";
import { useReauthentication } from "~/composable";
import { errorMessage } from "~/services/api-errors";
import {
  listEnvironments,
  type Environment,
} from "~/services/environments.api";
import { listSecrets, type SecretMetadata } from "~/services/secrets.api";
import {
  createShare,
  getShares,
  revokeShare,
  shareFolders,
  type PublicShare,
  type ShareFolder,
  type ShareSettings,
  type ShareSource,
} from "~/services/sharing.api";
import { copyText } from "~/utils/clipboard";

const settings = ref<ShareSettings>();
const form = ref<"text" | "saved">("text");
const title = ref("");
const value = ref("");
const environmentId = ref("");
const folderId = ref("");
const key = ref("");
const environments = ref<Environment[]>([]);
const folders = ref<ShareFolder[]>([]);
const secrets = ref<SecretMetadata[]>([]);
const views = ref(1);
const expiresAt = ref(localTime(Date.now() + 15 * 60_000));
const confirmation = ref(false);
const success = ref<{ url: string; share: PublicShare }>();
const error = ref("");
const status = ref("");
const loading = ref(true);
const newLink = ref<HTMLInputElement>();
const loadingOptions = ref(false);
const submitting = ref(false);
const revoking = ref("");
const operation = new AbortController();
const { runWithReauth } = useReauthentication();
const field =
  "w-full rounded-control border border-line bg-canvas px-3 py-2 text-sm text-ink-strong";
const writable = (level?: string) =>
  ["write", "manage", "project_manager"].includes(level ?? "");

function localTime(ms: number) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function displayTime(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleString();
}

async function refreshShares() {
  error.value = "";
  try {
    settings.value = await getShares();
  } catch (cause) {
    error.value = errorMessage(cause, "Could not load public sharing.");
  } finally {
    loading.value = false;
  }
}
onMounted(refreshShares);
onUnmounted(() => {
  operation.abort();
  value.value = "";
  success.value = undefined;
});

watch(form, async (mode, _, cleanup) => {
  confirmation.value = false;
  value.value = "";
  if (mode !== "saved" || environments.value.length) return;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  loadingOptions.value = true;
  try {
    environments.value = (
      await listEnvironments(undefined, controller.signal)
    ).filter((env) => writable(env.level));
  } catch (cause) {
    if (!controller.signal.aborted)
      error.value = errorMessage(cause, "Could not load environments.");
  } finally {
    if (!controller.signal.aborted) loadingOptions.value = false;
  }
});

watch(environmentId, async (id, _, cleanup) => {
  folderId.value = "";
  folders.value = [];
  if (!id) return;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  try {
    folders.value = (await shareFolders(id, controller.signal)).filter(
      (folder) => writable(folder.level),
    );
    folderId.value =
      folders.value.find((folder) => folder.path === "/")?.id ?? "";
  } catch (cause) {
    if (!controller.signal.aborted)
      error.value = errorMessage(cause, "Could not load folders.");
  }
});

watch(folderId, async (id, _, cleanup) => {
  key.value = "";
  secrets.value = [];
  if (!id) return;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  try {
    secrets.value = (await listSecrets(id, controller.signal)).filter(
      (secret) => !secret.file,
    );
  } catch (cause) {
    if (!controller.signal.aborted)
      error.value = errorMessage(cause, "Could not load secret keys.");
  }
});

const source = computed<ShareSource | null>(() =>
  form.value === "text"
    ? title.value.trim() && value.value
      ? { kind: "text", title: title.value.trim(), value: value.value }
      : null
    : folderId.value && key.value
      ? { kind: "saved", collectionId: folderId.value, key: key.value }
      : null,
);

async function submit() {
  if (
    submitting.value ||
    !confirmation.value ||
    !settings.value?.enabled ||
    !source.value
  )
    return;
  const date = new Date(expiresAt.value);
  if (Number.isNaN(date.getTime())) return;
  const body = {
    source: source.value,
    expiresAt: date.toISOString(),
    views: views.value,
  };
  error.value = "";
  status.value = "";
  submitting.value = true;
  try {
    await runWithReauth(async () => {
      success.value = await createShare(body, operation.signal);
    }, operation.signal);
    if (success.value) {
      settings.value.shares.push(success.value.share);
      await nextTick();
      newLink.value?.focus();
    }
    value.value = "";
    confirmation.value = false;
  } catch (cause) {
    error.value = errorMessage(cause, "Could not create the public link.");
  } finally {
    submitting.value = false;
  }
}

async function copy() {
  if (success.value)
    status.value = (await copyText(success.value.url))
      ? "Link copied."
      : "Select and copy the link.";
}

async function revoke(id: string) {
  if (revoking.value) return;
  revoking.value = id;
  error.value = "";
  try {
    await revokeShare(id);
    if (settings.value)
      settings.value.shares = settings.value.shares.filter(
        (share) => share.id !== id,
      );
    if (success.value?.share.id === id) success.value = undefined;
    status.value = "Public link revoked.";
  } catch (cause) {
    error.value = errorMessage(cause, "Could not revoke that public link.");
  } finally {
    revoking.value = "";
  }
}
</script>

<template>
  <DashboardLayout>
    <div class="page-width flex flex-col gap-5 py-6 lg:py-8">
      <PageHeader
        title="Public sharing"
        subtitle="Create a link that anyone can open until its expiration date or view limit." />
      <p v-if="loading" class="text-sm text-ink-muted" role="status">
        Loading public sharing…
      </p>
      <p
        v-if="error"
        class="rounded-card border border-line bg-panel p-4 text-sm text-ink-strong"
        role="alert">
        {{ error }}
      </p>
      <p
        v-if="settings && !settings.enabled"
        class="rounded-card border border-line bg-panel p-5 text-sm text-ink-muted">
        Public link creation is disabled. A server operator can enable it with
        <code>DOPBASE_PUBLIC_SHARING=true</code> and a public HTTPS URL.
      </p>
      <div
        v-if="settings"
        class="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <form
          v-if="settings.enabled"
          class="flex flex-col gap-4 rounded-card border border-line bg-panel p-5 sm:p-6"
          @submit.prevent="submit">
          <h2 class="text-base font-semibold text-ink-strong">
            Create a public link
          </h2>
          <fieldset class="flex flex-wrap gap-4 text-sm">
            <legend class="mb-2 font-medium text-ink-strong">
              Secret source
            </legend>
            <label
              ><input v-model="form" type="radio" value="text" /> Enter secret
              text</label
            >
            <label
              ><input v-model="form" type="radio" value="saved" /> Choose a
              saved secret</label
            >
          </fieldset>
          <template v-if="form === 'text'">
            <label class="grid gap-1.5 text-sm">
              <span class="font-medium text-ink-strong">Title</span>
              <input
                v-model="title"
                :class="field"
                required
                maxlength="96"
                placeholder="Shown to the recipient" />
            </label>
            <label class="grid gap-1.5 text-sm">
              <span class="font-medium text-ink-strong">Secret text</span>
              <textarea
                v-model="value"
                :class="[field, 'resize-y font-mono']"
                rows="5"
                required
                autocomplete="off"
                spellcheck="false" />
            </label>
          </template>
          <template v-else>
            <label class="grid gap-1.5 text-sm"
              ><span id="share-environmentId-label">Environment</span>
              <select
                aria-labelledby="share-environmentId-label"
                v-model="environmentId"
                :class="field"
                required
                :disabled="loadingOptions">
                <option value="">
                  {{ loadingOptions ? "Loading…" : "Select an environment" }}
                </option>
                <option
                  v-for="env in environments"
                  :key="env.id"
                  :value="env.id">
                  {{ env.projectName }}/{{ env.name }}
                </option>
              </select>
            </label>
            <label class="grid gap-1.5 text-sm"
              ><span id="share-folderId-label">Folder</span>
              <select
                aria-labelledby="share-folderId-label"
                v-model="folderId"
                :class="field"
                required
                :disabled="!environmentId">
                <option value="">Select a folder</option>
                <option
                  v-for="folder in folders"
                  :key="folder.id"
                  :value="folder.id">
                  {{ folder.path }}
                </option>
              </select>
            </label>
            <label class="grid gap-1.5 text-sm"
              ><span id="share-key-label">Secret key</span>
              <select
                aria-labelledby="share-key-label"
                v-model="key"
                :class="field"
                required
                :disabled="!folderId">
                <option value="">Select a text secret</option>
                <option
                  v-for="secret in secrets"
                  :key="secret.key"
                  :value="secret.key">
                  {{ secret.key }}
                </option>
              </select>
            </label>
          </template>
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="grid gap-1.5 text-sm">
              <span class="font-medium text-ink-strong"
                >Expiration date and time</span
              >
              <input
                v-model="expiresAt"
                :class="field"
                type="datetime-local"
                :max="localTime(Date.now() + settings.maxMinutes * 60_000)"
                required />
              <small class="text-ink-muted"
                >Your local time. Up to 7 days.</small
              >
            </label>
            <label class="grid gap-1.5 text-sm">
              <span class="font-medium text-ink-strong">Maximum views</span>
              <input
                v-model.number="views"
                :class="field"
                type="number"
                min="1"
                :max="settings.maxViews"
                required />
              <small class="text-ink-muted">Set 1 for a one-time link.</small>
            </label>
          </div>
          <label class="flex items-start gap-2 text-sm text-ink-strong">
            <input
              v-model="confirmation"
              class="mt-1"
              type="checkbox"
              required />
            I understand anyone with this link can reveal the secret.
          </label>
          <DbButton
            class="self-start"
            variant="primary"
            type="submit"
            :loading="submitting"
            :disabled="!confirmation || !source"
            >Create public link</DbButton
          >
        </form>

        <section
          class="flex flex-col gap-3 rounded-card border border-line bg-panel p-5 sm:p-6"
          aria-label="Your active links">
          <div class="flex items-center justify-between gap-3">
            <h2 class="text-base font-semibold text-ink-strong">
              Your active links
            </h2>
            <DbButton size="sm" :loading="loading" @click="refreshShares"
              >Refresh</DbButton
            >
          </div>
          <p v-if="settings.shares.length === 0" class="text-sm text-ink-muted">
            You have no active links.
          </p>
          <ul v-else class="divide-y divide-line">
            <li
              v-for="share in settings.shares"
              :key="share.id"
              class="flex items-start justify-between gap-3 py-3">
              <div class="min-w-0">
                <p class="break-words text-sm font-medium text-ink-strong">
                  {{ share.title }}
                </p>
                <p class="text-xs text-ink-muted">
                  {{ share.remaining }} of {{ share.views }} views left
                </p>
                <p class="text-xs text-ink-muted">
                  Expires {{ displayTime(share.expiresAt) }}
                </p>
              </div>
              <DbButton
                size="sm"
                :aria-label="`Revoke ${share.title}`"
                :loading="revoking === share.id"
                @click="revoke(share.id)"
                >Revoke</DbButton
              >
            </li>
          </ul>
        </section>
      </div>
      <section
        v-if="success"
        class="flex flex-col gap-3 rounded-card border border-line bg-panel p-5"
        aria-label="New public link">
        <h2 class="text-base font-semibold text-ink-strong">
          Your public link is ready
        </h2>
        <label class="grid gap-1.5 text-sm"
          >Public link
          <input
            ref="newLink"
            :value="success.url"
            :class="[field, 'font-mono']"
            readonly
            @focus="($event.target as HTMLInputElement).select()" />
        </label>
        <p class="text-sm text-ink-muted">
          Copy it now. Only the share settings are kept in your list.
        </p>
        <DbButton class="self-start" variant="primary" @click="copy"
          >Copy public link</DbButton
        >
      </section>
      <p v-if="status" class="text-sm text-ink-strong" role="status">
        {{ status }}
      </p>
    </div>
  </DashboardLayout>
</template>
