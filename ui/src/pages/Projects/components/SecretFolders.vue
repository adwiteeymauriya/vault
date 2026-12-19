<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import { computed, onMounted, ref, watch, onUnmounted } from "vue";
import { NARROW_SCREEN, useMediaQuery } from "~/composable/media-query";
import { apiRequest } from "~/services/http.client";
import { reaches, type Level } from "~/services/access.api";
import type { Environment } from "~/services";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  PlusIcon,
  PencilIcon,
  ShieldIcon,
  TrashIcon,
} from "~/assets/icons";
import {
  DbButton,
  DbMenu,
  DbMenuItem,
  DbInput,
  DbSelect,
} from "~/components/ui";

const props = defineProps<{ environment: Environment }>();
type Folder = { id: string; path: string; level?: Level };
const endpoint =
  "/api/v1/environments/" +
  encodeURIComponent(props.environment.id) +
  "/folders";
const folders = ref<Folder[]>([
  { id: props.environment.id, path: "/", level: props.environment.level },
]);
const route = useRoute();
const router = useRouter();
const folderPath = computed(() => {
  const parts = route.params.folder;
  if (!parts) return "/";
  // A segment must not smuggle a second path through an encoded slash.
  if (!Array.isArray(parts) || parts.some((p) => !p || p.includes("/")))
    return null;
  return "/" + parts.join("/");
});
const current = computed(() =>
  folders.value.find((f) => f.path === folderPath.value),
);
const selected = computed(() => current.value?.id);
const loaded = ref(false);
const scope = new AbortController();
onUnmounted(() => scope.abort());
const narrow = useMediaQuery(NARROW_SCREEN);
const actions = computed(() => {
  const access = { op: "access", label: "Folder access", icon: ShieldIcon };
  return current.value?.path === "/"
    ? [access]
    : [
        { op: "move", label: "Rename or move", icon: PencilIcon },
        access,
        { op: "delete", label: "Delete", icon: TrashIcon },
      ];
});
const action = ref("");
const path = ref("");
const subject = ref("");
const level = ref("read");
const busy = ref(false);
const error = ref("");

const descendants = computed(() => {
  const folder = current.value;
  if (!folder) return [];
  const prefix = folder.path === "/" ? "/" : folder.path + "/";
  return folders.value.filter(
    (f) => f.id !== folder.id && f.path.startsWith(prefix),
  );
});

function locationFor(folder: Folder, key = "") {
  return {
    name: "environment",
    params: {
      projectRef: route.params.projectRef,
      environmentName: props.environment.name,
      folder: folder.path === "/" ? [] : folder.path.slice(1).split("/"),
    },
    query: key ? { q: key } : {},
  };
}
function selectFolder(id: string, key = "") {
  const target = folders.value.find((f) => f.id === id);
  if (target) void router.push(locationFor(target, key));
  open("");
}
watch(folderPath, () => open(""));
function open(op: string) {
  action.value = op;
  error.value = "";
  const base = current.value?.path ?? "/";
  path.value = op === "create" && base !== "/" ? base + "/" : base;
}
async function refresh() {
  const { data } = await apiRequest<Folder[]>(endpoint, {
    signal: scope.signal,
  });
  folders.value = data;
  loaded.value = true;
}
onMounted(async () => {
  try {
    await refresh();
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
    await refresh();
    if (scope.signal.aborted || folderPath.value !== from || op === "access")
      return;
    const target = folders.value.find(
      (f) => f.id === (op === "delete" ? props.environment.id : data.id),
    );
    if (target) {
      const next = locationFor(target);
      if (op === "create") await router.push(next);
      else
        await router.replace({
          ...next,
          query: op === "move" ? route.query : {},
        });
    }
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
      <DbMenu align="start">
        <template #trigger="{ toggle, attrs }">
          <button
            v-bind="attrs"
            type="button"
            data-testid="folder-switcher"
            :aria-label="
              current
                ? `Folder ${current.path}. Switch folder`
                : 'Select folder'
            "
            :title="current?.path"
            :disabled="busy || !folders.length"
            class="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-control border border-line bg-panel py-1 pl-2 pr-1.5 transition-colors hover:bg-raised aria-expanded:bg-raised disabled:cursor-default disabled:opacity-50 pointer-coarse:min-h-11"
            @click="toggle">
            <FolderIcon
              aria-hidden="true"
              class="h-4 w-4 shrink-0 text-ink-muted" />
            <span
              class="truncate font-mono text-sm font-medium leading-[22px] text-ink-strong sm:max-w-64">
              {{
                current?.path === "/"
                  ? "Root"
                  : (current?.path ?? "Select folder")
              }}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              class="h-4 w-4 shrink-0 text-ink-muted" />
          </button>
        </template>
        <DbMenuItem
          v-for="folder in folders"
          :key="folder.id"
          :selected="folder.id === selected"
          :title="folder.path"
          @select="selectFolder(folder.id)">
          <template #icon><FolderIcon class="h-4 w-4" /></template>
          <span class="font-mono">{{
            folder.path === "/" ? "Root" : folder.path
          }}</span>
          <template #trailing>
            <CheckIcon
              v-if="folder.id === selected"
              class="h-4 w-4 shrink-0 text-accent-strong" />
          </template>
        </DbMenuItem>
      </DbMenu>
      <template v-if="reaches(environment.level, 'manage') && current">
        <DbButton
          size="sm"
          class="pointer-coarse:min-h-11"
          :disabled="busy"
          @click="open('create')">
          <PlusIcon aria-hidden="true" class="h-4 w-4" /> New folder
        </DbButton>
        <DbMenu v-if="narrow" label="Folder actions">
          <DbMenuItem
            v-for="item in actions"
            :key="item.op"
            :disabled="busy"
            :tone="item.op === 'delete' ? 'danger' : 'default'"
            @select="open(item.op)">
            <template #icon
              ><component :is="item.icon" class="h-4 w-4"
            /></template>
            {{ item.label }}
          </DbMenuItem>
        </DbMenu>
        <template v-else>
          <DbButton
            v-for="item in actions"
            :key="item.op"
            size="sm"
            variant="ghost"
            class="pointer-coarse:min-h-11"
            :disabled="busy"
            @click="open(item.op)">
            <component :is="item.icon" aria-hidden="true" class="h-4 w-4" />
            {{ item.label }}
          </DbButton>
        </template>
      </template>
    </div>
    <form
      v-if="action && current"
      class="flex flex-wrap items-center gap-2"
      @submit.prevent="save">
      <DbInput
        v-if="action === 'create' || action === 'move'"
        v-model="path"
        class="w-full sm:w-80"
        label="Full destination path"
        mono
        required />
      <template v-else-if="action === 'access'">
        <DbInput
          v-model="subject"
          class="w-full sm:w-80"
          label="Subject"
          required
          placeholder="account:ID, runner:ID or token:ID" />
        <DbSelect
          v-model="level"
          label="Maximum access"
          :options="
            ['none', 'metadata', 'read', 'write'].map((value) => ({
              label: value,
              value,
            }))
          " />
      </template>
      <span v-else>Delete empty folder {{ current.path }}?</span>
      <DbButton
        type="submit"
        :variant="action === 'delete' ? 'danger' : 'primary'"
        :disabled="busy"
        >Confirm</DbButton
      >
      <DbButton
        type="button"
        variant="secondary"
        :disabled="busy"
        @click="open('')"
        >Cancel</DbButton
      >
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <code
      v-if="current?.id.startsWith('fld_')"
      class="block break-all text-xs text-ink-muted"
      >{{ environment.projectName }}/{{ environment.name
      }}{{ current.path }}</code
    >
  </section>
  <slot
    v-if="current"
    :folder="current"
    :descendants="descendants"
    :select-folder="selectFolder" />
  <p v-else-if="loaded" role="alert">
    Folder unavailable. Select an accessible folder.
  </p>
</template>
