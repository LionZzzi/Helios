<script setup lang="ts">
import { siMysql, siPostgresql } from 'simple-icons'
import type { Kind } from '../types'
defineProps<{ kind: Kind }>()
</script>
<template>
  <svg
    class="engine"
    viewBox="0 0 24 24"
    :style="{ color: kind === 'mysql' ? 'var(--mysql)' : 'var(--pg)' }"
    aria-hidden="true"
  >
    <path fill="currentColor" :d="kind === 'mysql' ? siMysql.path : siPostgresql.path" />
  </svg>
</template>
