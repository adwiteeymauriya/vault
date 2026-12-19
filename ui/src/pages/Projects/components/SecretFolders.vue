<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { apiRequest } from "~/services/http.client";
import { reaches, type Level } from "~/services/access.api";
import type { Environment } from "~/services";
import { DbButton } from "~/components/ui";

const props = defineProps<{ environment: Environment }>();
type Folder = { id: string; path: string; level?: Level };
const endpoint =
  "/api/v1/environments/" +
  encodeURIComponent(props.environment.id) +
  "/folders";
const folders = ref<Folder[]>([
  { id: props.environment.id, path: "/", level: props.environment.level },
]);
// Return to the last folder after the separate import screen. Store only
// an ID and validate it against fresh permissions before mounting the panel.
const selectionKey = "dopbase.folder." + props.environment.id;
const selected = ref(
  sessionStorage.getItem(selectionKey) || props.environment.id,
);
function remember() {
  if (selected.value === props.environment.id)
    sessionStorage.removeItem(selectionKey);
  else sessionStorage.setItem(selectionKey, selected.value);
}
const current = computed(() =>
  folders.value.find((f) => f.id === selected.value),
);
const action = ref("");
const path = ref("");
const subject = ref("");
const level = ref("read");
const busy = ref(false);
const error = ref("");

function open(op: string) {
  action.value = op;
  error.value = "";
  const base = current.value?.path ?? "/";
  path.value = op === "create" && base !== "/" ? base + "/" : base;
}
async function refresh(id: string) {
  const { data } = await apiRequest<Folder[]>(endpoint);
  folders.value = data;
  selected.value = data.some((f) => f.id === id) ? id : "";
  if (selected.value) remember();
  else sessionStorage.removeItem(selectionKey);
}
onMounted(async () => {
  try {
    await refresh(selected.value);
  } catch {
    error.value = "Could not load folders. Reload to try again.";
  }
});
async function save() {
  if (!current.value || busy.value) return;
  busy.value = true;
  const op = action.value;
  const from = current.value.path;
  const body =
    op === "create"
      ? { op, path: path.value }
      : op === "move"
        ? { op, path: from, to: path.value }
        : op === "access"
          ? { op, path: from, subject: subject.value, level: level.value }
          : { op, path: from };
  try {
    const { data } = await apiRequest<{ id: string }>(endpoint, {
      method: "POST",
      body,
    });
    open("");
    await refresh(op === "delete" ? props.environment.id : data.id);
  } catch {
    error.value =
      "Check the path, permissions and folder contents, then reload to verify the change.";
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section aria-label="Secret folders" class="mb-4 space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <label
        >Folder
        <select
          v-model="selected"
          class="max-w-80 rounded border p-2"
          :disabled="busy"
          @change="
            remember();
            open('');
          ">
          <option v-for="folder in folders" :key="folder.id" :value="folder.id">
            {{ folder.path }}
          </option>
        </select></label
      >
      <template v-if="reaches(environment.level, 'manage') && current">
        <DbButton variant="secondary" @click="open('create')"
          >New folder</DbButton
        >
        <DbButton
          v-if="current.path !== '/'"
          variant="secondary"
          @click="open('move')"
          >Rename or move</DbButton
        >
        <DbButton
          v-if="current.path !== '/'"
          variant="secondary"
          @click="open('delete')"
          >Delete</DbButton
        >
        <DbButton variant="secondary" @click="open('access')"
          >Folder access</DbButton
        >
      </template>
    </div>
    <form
      v-if="action && current"
      class="flex flex-wrap items-center gap-2"
      @submit.prevent="save">
      <label v-if="action === 'create' || action === 'move'"
        >Full destination path
        <input v-model="path" class="rounded border p-2" required
      /></label>
      <template v-else-if="action === 'access'">
        <label
          >Subject
          <input
            v-model="subject"
            required
            placeholder="account:ID, runner:ID or token:ID"
            class="w-72 rounded border p-2"
        /></label>
        <select
          v-model="level"
          aria-label="Maximum access"
          class="rounded border p-2">
          <option
            v-for="cap in ['none', 'metadata', 'read', 'write']"
            :key="cap">
            {{ cap }}
          </option>
        </select>
      </template>
      <span v-else>Delete empty folder {{ current.path }}?</span>
      <DbButton type="submit" :disabled="busy">Confirm</DbButton>
      <DbButton
        type="button"
        variant="secondary"
        :disabled="busy"
        @click="open('')"
        >Cancel</DbButton
      >
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <code v-if="current?.id.startsWith('fld_')"
      >{{ environment.projectName }}/{{ environment.name
      }}{{ current.path }}</code
    >
  </section>
  <slot v-if="current" :folder="current" />
  <p v-else>Select an accessible folder.</p>
</template>
