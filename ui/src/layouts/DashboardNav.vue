<script setup lang="ts">
import type { Component } from "vue";
import {
  ArchiveIcon,
  BotIcon,
  FolderIcon,
  HistoryIcon,
  KeyIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  UserIcon,
  UsersIcon,
} from "~/assets/icons";
import type { PageName, SidebarSection } from "~/navigation/access-map";
import AccountMenu from "./AccountMenu.vue";

/**
 * DashboardNav — the grouped sidebar navigation plus the account menu.
 * DashboardLayout renders it in the desktop sidebar and in the navigation
 * sheet on narrow screens, so both stay in sync. The sections arrive
 * already filtered by the capability map.
 */
const props = defineProps<{
  sections: SidebarSection[];
  activePage: PageName | null;
  /** The item just clicked, while its page loads. */
  pendingPage?: PageName | null;
  email: string;
  roleName: string;
  showPersonalTokens: boolean;
  cloudConsoleUrl: string | null;
  loggingOut: boolean;
}>();

const emit = defineEmits<{ logout: []; prefetch: [name: PageName] }>();

/** The item drawn as current: the one just clicked, or the open page. */
function shownAsCurrent(name: PageName): boolean {
  return name === (props.pendingPage ?? props.activePage);
}

const icons: Record<PageName, Component> = {
  projects: FolderIcon,
  audit: HistoryIcon,
  users: UserIcon,
  agents: BotIcon,
  groups: UsersIcon,
  roles: SlidersHorizontalIcon,
  "secret-sharing": KeyIcon,
  "mcp-setup": BotIcon,
  status: ServerIcon,
  backups: ArchiveIcon,
  sso: KeyIcon,
};
</script>

<template>
  <nav
    class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-1"
    aria-label="Primary">
    <section
      v-for="section in sections"
      :key="section.label"
      class="flex flex-col gap-0.5 py-2"
      :aria-label="section.label">
      <p class="px-2.5 py-1 text-sm font-medium leading-5 text-ink-faint">
        {{ section.label }}
      </p>
      <RouterLink
        v-for="item in section.items"
        :key="item.name"
        :to="{ name: item.name }"
        class="group flex h-[34px] items-center gap-2.5 rounded-control px-2.5 text-sm font-medium leading-5 transition-colors pointer-coarse:min-h-11"
        :class="
          shownAsCurrent(item.name)
            ? 'bg-accent-soft text-ink-strong'
            : 'text-ink hover:bg-raised hover:text-ink-strong'
        "
        :aria-current="item.name === activePage ? 'page' : undefined"
        :data-pending="item.name === pendingPage || undefined"
        @pointerenter="emit('prefetch', item.name)"
        @focus="emit('prefetch', item.name)"
        @touchstart.passive="emit('prefetch', item.name)">
        <component
          :is="icons[item.name]"
          class="h-4 w-4 shrink-0"
          :class="
            shownAsCurrent(item.name)
              ? 'text-accent-strong'
              : 'text-ink-muted group-hover:text-ink-strong'
          " />
        <span class="truncate">{{ item.label }}</span>
      </RouterLink>
    </section>
  </nav>

  <div class="border-t border-line-soft px-3 pb-3 pt-2">
    <AccountMenu
      :email="email"
      :role-name="roleName"
      :show-personal-tokens="showPersonalTokens"
      :cloud-console-url="cloudConsoleUrl"
      :logging-out="loggingOut"
      @logout="emit('logout')" />
  </div>
</template>
