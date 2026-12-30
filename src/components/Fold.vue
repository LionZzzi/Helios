<script setup lang="ts">
defineProps<{ open: boolean }>()
function leaving(el: Element) {
  el.setAttribute('inert', '')
}
</script>

<template>
  <Transition name="fold" @before-leave="leaving">
    <div v-if="open" class="fold">
      <div><slot /></div>
    </div>
  </Transition>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .fold-enter-active,
  .fold-leave-active {
    display: grid;
    grid-template-rows: 1fr;
    transition:
      grid-template-rows var(--fold-motion),
      opacity var(--fold-motion);
  }
  .fold-enter-from,
  .fold-leave-to {
    grid-template-rows: 0fr;
    opacity: 0;
  }
  .fold-enter-active > div,
  .fold-leave-active > div {
    min-width: 0;
    min-height: 0;
    overflow: clip;
  }
}
</style>
