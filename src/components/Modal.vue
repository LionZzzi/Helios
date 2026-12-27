<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { X } from '@lucide/vue'
defineProps<{ title: string; width?: number; busy?: boolean }>()
defineEmits<{ close: [] }>()
const el = ref<HTMLDialogElement>()
onMounted(() => el.value?.showModal())
onBeforeUnmount(() => el.value?.close())
</script>
<template>
  <dialog
    ref="el"
    :aria-label="title"
    :style="{ width: (width || 430) + 'px' }"
    @cancel.prevent="!busy && $emit('close')"
    @keydown.stop
  >
    <div class="dialog-head">
      <strong>{{ title }}</strong>
      <button class="icon" title="关闭" @click="!busy && $emit('close')"><X /></button>
    </div>
    <slot />
  </dialog>
</template>
