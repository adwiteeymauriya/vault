<script setup lang="ts">
import { keyFilter } from "./keyFilter";
import { computed, ref, watch } from "vue";
import { FolderIcon, ChevronRightIcon, KeyIcon } from "~/assets/icons";
import { DbAlert, DbButton } from "~/components/ui";
import { apiRequest } from "~/services/http.client";

type Folder = { id: string; path: string };
export type FolderScope = {
  environmentId: string;
  path: string;
  descendants: Folder[];
};
const props = defineProps<{
  scope: FolderScope;
  folderId: string;
  filter: string;
  localCount: number;
}>();
const emit = defineEmits<{ open: [id: string, key?: string] }>();
const query = computed(() => props.filter.trim().toLowerCase());
const expanded = ref(false);
const children = computed(() => {
  // A grant can expose a deep folder without exposing its parent.
  const paths = new Set(props.scope.descendants.map((f) => f.path));
  return props.scope.descendants.filter((f) => {
    let parent = f.path.slice(0, f.path.lastIndexOf("/"));
    while (parent && parent !== props.scope.path) {
      if (paths.has(parent)) return false;
      parent = parent.slice(0, parent.lastIndexOf("/"));
    }
    return true;
  });
});

type IndexedFolder = Folder & { keys: string[] };
const index = ref<IndexedFolder[] | null>(null);
const failed = ref(false);
const retry = ref(0);
const limit = ref(50);
watch(query, () => {
  limit.value = 50;
});
// Load authorized names once per search. Typing more characters never
// requests another key index or any secret values.
watch(
  [
    () => !!query.value,
    () => props.folderId,
    () => props.scope.descendants,
    retry,
  ],
  async ([active], _, onCleanup) => {
    index.value = null;
    failed.value = false;
    if (!active) return;
    const request = new AbortController();
    onCleanup(() => request.abort());
    try {
      const url =
        "/api/v1/environments/" +
        encodeURIComponent(props.scope.environmentId) +
        "/folders?keysUnder=" +
        encodeURIComponent(props.folderId);
      const { data } = await apiRequest<IndexedFolder[]>(url, {
        signal: request.signal,
      });
      if (!request.signal.aborted) index.value = data;
    } catch {
      if (!request.signal.aborted) failed.value = true;
    }
  },
  { immediate: true },
);
const matchesKey = computed(() => keyFilter(query.value));
const matches = computed(() =>
  (index.value ?? []).flatMap((folder) =>
    folder.keys.filter(matchesKey.value).map((key) => ({ folder, key })),
  ),
);
</script>
<template>
  <section v-if="!query" aria-label="Subfolders" class="space-y-2">
    <div class="flex items-center justify-between text-xs text-ink-muted">
      <span
        >Subfolders ({{ children.length }}) · Filter keys includes nested
        folders</span
      >
      <DbButton
        v-if="children.length > 6"
        size="sm"
        variant="ghost"
        @click="expanded = !expanded"
        >{{ expanded ? "Show fewer" : "Show all" }}</DbButton
      >
    </div>
    <div
      class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
      <button
        v-for="f in children.slice(0, expanded ? undefined : 6)"
        :key="f.id"
        type="button"
        class="flex min-w-0 cursor-pointer items-center gap-2 rounded-control border border-line bg-panel px-3 py-2 text-sm hover:bg-raised pointer-coarse:min-h-11"
        :title="f.path"
        @click="emit('open', f.id)">
        <FolderIcon
          class="h-4 w-4 shrink-0 text-ink-muted"
          aria-hidden="true" />
        <span class="truncate font-mono">{{
          f.path.slice(scope.path === "/" ? 1 : scope.path.length + 1)
        }}</span>
        <ChevronRightIcon
          class="ml-auto h-4 w-4 shrink-0 text-ink-muted"
          aria-hidden="true" />
      </button>
    </div>
  </section>
  <section v-else aria-label="Subfolder results" class="space-y-2">
    <DbAlert v-if="failed"
      >Could not search subfolders.
      <button type="button" class="cursor-pointer underline" @click="retry++">
        Retry
      </button></DbAlert
    >
    <p v-else class="text-sm text-ink-muted" role="status">
      <template v-if="!index">Searching subfolders…</template>
      <template v-else-if="!matches.length && !localCount"
        >No keys match “{{ filter.trim() }}” in this folder or its
        subfolders.</template
      >
      <template v-else
        >{{ localCount }} in this folder · {{ matches.length }} in
        subfolders</template
      >
    </p>
    <div
      v-if="matches.length"
      class="max-h-80 overflow-y-auto rounded-card border border-line bg-panel">
      <button
        v-for="{ folder, key } in matches.slice(0, limit)"
        :key="folder.id + ':' + key"
        type="button"
        class="flex w-full cursor-pointer items-center gap-3 border-b border-line-soft px-4 py-3 text-left text-sm last:border-0 hover:bg-raised"
        @click="emit('open', folder.id, key)">
        <KeyIcon aria-hidden="true" class="h-4 w-4 shrink-0 text-ink-muted" />
        <span
          class="grid min-w-0 flex-1 gap-1 font-mono sm:grid-cols-2 sm:gap-4">
          <span class="break-all text-ink-strong">{{ key }}</span>
          <span class="break-all text-ink-muted">{{ folder.path }}</span>
        </span>
        <ChevronRightIcon
          class="h-4 w-4 shrink-0 text-ink-muted"
          aria-hidden="true" />
      </button>
      <DbButton
        v-if="matches.length > limit"
        variant="ghost"
        class="w-full"
        @click="limit += 50"
        >Show more ({{ matches.length - limit }} remaining)</DbButton
      >
    </div>
  </section>
</template>
