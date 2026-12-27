<script setup lang="ts">
import { siMysql, siPostgresql } from 'simple-icons'
import { FlaskConical } from '@lucide/vue'
defineProps<{ kind: string }>()
</script>
<template>
  <FlaskConical v-if="kind === 'offline'" style="color: var(--amber)" />
  <svg
    v-else
    class="engine"
    viewBox="0 0 24 24"
    :style="{ color: kind === 'mysql' ? 'var(--mysql)' : 'var(--pg)' }"
    aria-hidden="true"
  >
    <path fill="currentColor" :d="kind === 'mysql' ? siMysql.path : siPostgresql.path" />
  </svg>
</template>
