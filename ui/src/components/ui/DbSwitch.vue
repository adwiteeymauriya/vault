<script setup lang="ts">
import { computed } from "vue";

/**
 * DbSwitch is a 41×24 pill toggle with a round white knob and Vault
 * purple active state. A visually hidden native checkbox keeps keyboard,
 * focus, and a11y behavior. The track and knob are presentation bound to
 * the model value. With `loading`, the change is on its way: the knob sits
 * where it is going on an outlined track, shows three dots, and the switch
 * takes no clicks. It stays at full strength, unlike `disabled`.
 * Presentation-only.
 */
const props = defineProps<{
  modelValue: boolean;
  label?: string;
  /** Keep the label for screen readers only, when the row already shows it. */
  hideLabel?: boolean;
  disabled?: boolean;
  loading?: boolean;
}>();

const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();

/** Where the knob sits: while loading, the value the switch is going to. */
const shownOn = computed(() =>
  props.loading ? !props.modelValue : props.modelValue,
);

function onChange(event: Event): void {
  const input = event.target as HTMLInputElement;
  emit("update:modelValue", input.checked);
  // The box shows the model, not the click: a parent that keeps the old
  // value (a failed load) must leave it unchecked, or the next click is
  // read backwards. A parent that takes the value re-checks it on render.
  input.checked = props.modelValue;
}
</script>

<template>
  <label
    class="inline-flex select-none items-center gap-2.5"
    :class="
      loading
        ? 'cursor-progress'
        : disabled
          ? 'cursor-default opacity-50'
          : 'cursor-pointer'
    ">
    <input
      type="checkbox"
      role="switch"
      class="peer sr-only"
      :checked="modelValue"
      :disabled="disabled || loading"
      :aria-busy="loading || undefined"
      :aria-label="hideLabel ? label : undefined"
      @change="onChange" />
    <!-- Track: 41×24px pill. While loading it is an outline, not a fill. -->
    <span
      aria-hidden="true"
      class="relative inline-flex h-6 w-[41px] shrink-0 rounded-full transition-[background-color,box-shadow] duration-200 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent motion-reduce:transition-none"
      :class="
        loading
          ? 'bg-accent-soft shadow-[inset_0_0_0_1px_var(--color-accent)]'
          : modelValue
            ? 'bg-accent shadow-[inset_0_0_0_1px_transparent]'
            : 'bg-ink-faint shadow-[inset_0_0_0_1px_transparent]'
      ">
      <!-- Knob: 20px white circle, 2px from the track edge. -->
      <span
        class="absolute left-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-white shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none"
        :class="shownOn ? 'translate-x-[17px]' : 'translate-x-0'">
        <!-- With reduced motion the dots stand still, stepped 100/70/40%. -->
        <span
          v-if="loading"
          class="flex items-center gap-[2px]"
          data-testid="switch-loading">
          <span
            class="h-[3px] w-[3px] rounded-full bg-accent motion-safe:animate-dot-wave" />
          <span
            class="h-[3px] w-[3px] rounded-full bg-accent motion-safe:animate-dot-wave motion-safe:[animation-delay:150ms] motion-reduce:opacity-70" />
          <span
            class="h-[3px] w-[3px] rounded-full bg-accent motion-safe:animate-dot-wave motion-safe:[animation-delay:300ms] motion-reduce:opacity-40" />
        </span>
      </span>
    </span>
    <span v-if="label && !hideLabel" class="text-sm text-ink">
      {{ label }}
    </span>
  </label>
</template>
