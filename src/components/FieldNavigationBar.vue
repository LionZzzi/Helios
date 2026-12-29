<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronRight,
  Funnel,
  SquareFunction,
  X,
  Keyboard,
  ArrowUpRight,
} from '@lucide/vue'
import type { FieldGraph, FieldRow } from '../lineage/fields'
import type { FieldNavigation, Route } from '../lineage/navigation'
import Modal from './Modal.vue'

const props = defineProps<{ fields: FieldGraph; nav: FieldNavigation; emptyHint?: string }>()
const trail = ref<HTMLElement>()
const resizeTrail = new ResizeObserver(() =>
  trail.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
)
watch(trail, (el) => {
  resizeTrail.disconnect()
  if (el) resizeTrail.observe(el)
})
onBeforeUnmount(() => resizeTrail.disconnect())
const stepsButton = ref<HTMLButtonElement>()
const keysButton = ref<HTMLButtonElement>()
const panel = ref<'steps' | 'keys'>()
const search = ref('')
const title = computed(() => {
  const choice = props.nav.choice
  if (!choice) return ''
  if (choice.far) return choice.direction === 'up' ? '选择最初上游' : '选择最终下游'
  return choice.direction === 'up' ? '选择上游字段' : '选择下游字段'
})
const options = computed(() => {
  const query = search.value.trim().toLowerCase()
  return (props.nav.choice?.routes ?? []).filter((route) =>
    props.fields.label(route.at(-1)!).toLowerCase().includes(query),
  )
})
const other = computed(() => {
  const path = new Set(props.nav.path)
  return [...(props.nav.trace?.rows ?? [])].filter((row) => !path.has(row))
})
const shortcuts = [
  ['搜索字段', '⌘ F'],
  ['上游 / 下游', '⌥ ← / →'],
  ['最初上游 / 最终下游', '⌥ ⇧ ← / →'],
  ['后退 / 前进', '⌘ [ / ]'],
  ['清除高亮或关闭浮层', 'Esc'],
]
watch(
  () => props.nav.choice,
  () => (search.value = ''),
)
watch(
  () => props.fields,
  () => (panel.value = undefined),
)
watch(
  () => props.nav.active,
  async () => {
    await nextTick()
    trail.value?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  },
)

function choose(route: Route) {
  const choice = props.nav.choice
  if (choice) props.nav.follow(route, choice.direction)
}
async function dismiss() {
  const trigger =
    panel.value === 'steps'
      ? stepsButton.value
      : panel.value === 'keys'
        ? keysButton.value
        : trail.value?.querySelector<HTMLButtonElement>('[aria-current]')
  panel.value = undefined
  props.nav.choice = undefined
  await nextTick()
  trigger?.focus({ preventScroll: true })
}
function visit(row: FieldRow) {
  if (panel.value && row === props.nav.active) return dismiss()
  panel.value = undefined
  props.nav.select(row.nodeId, row)
}
// WebKit can leave mouse-activated buttons unfocused. Keep shortcuts local to the graph.
function focusControl(event: MouseEvent) {
  if (document.activeElement === document.body)
    (event.target as Element).closest('button')?.focus({ preventScroll: true })
}
function optionKeys(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const list = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')]
  if (!list.length) return
  const index = list.indexOf(document.activeElement as HTMLButtonElement)
  const next = e.key === 'ArrowDown' ? index + 1 : index <= 0 ? list.length - 1 : index - 1
  list[next % list.length].focus()
  e.preventDefault()
}
</script>

<template>
  <div class="tools" role="group" aria-label="字段操作" @click="focusControl">
    <button
      aria-label="最初上游"
      title="跳到最初上游 (⌥⇧←)"
      aria-keyshortcuts="Alt+Shift+ArrowLeft"
      :disabled="!nav.ends.up.length"
      @click="nav.active && nav.jump(nav.active, 'up', true)"
    >
      <ArrowLeftToLine />
      <span>最初上游</span>
    </button>
    <button
      aria-label="最终下游"
      title="跳到最终下游 (⌥⇧→)"
      aria-keyshortcuts="Alt+Shift+ArrowRight"
      :disabled="!nav.ends.down.length"
      @click="nav.active && nav.jump(nav.active, 'down', true)"
    >
      <ArrowRightToLine />
      <span>最终下游</span>
    </button>
    <i class="divider" />
    <button
      aria-label="只看相关"
      :aria-pressed="nav.isolated"
      :title="nav.isolated ? '恢复全图' : '只显示选中字段的上下游'"
      :disabled="!nav.active"
      @click="nav.isolated = !nav.isolated"
    >
      <Funnel />
      <span>{{ nav.isolated ? '恢复全图' : '只看相关' }}</span>
    </button>
    <button
      ref="stepsButton"
      aria-label="沿途表达式"
      title="查看沿途表达式"
      :disabled="!nav.active"
      @click="panel = 'steps'"
    >
      <SquareFunction />
      <span>沿途表达式</span>
    </button>
  </div>
  <div class="navigation" @click="focusControl">
    <slot />
    <i class="divider" />
    <button
      class="icon"
      aria-label="后退"
      title="后退 (⌘[)"
      aria-keyshortcuts="Meta+["
      :disabled="!nav.canBack"
      @click="nav.move(-1)"
    >
      <ArrowLeft />
    </button>
    <button
      class="icon"
      aria-label="前进"
      title="前进 (⌘])"
      aria-keyshortcuts="Meta+]"
      :disabled="!nav.canForward"
      @click="nav.move(1)"
    >
      <ArrowRight />
    </button>
    <i class="divider" />
    <nav v-if="nav.active" ref="trail" class="trail" aria-label="字段路径">
      <template v-for="(row, i) in nav.path" :key="i">
        <ChevronRight v-if="i" />
        <button
          :aria-current="nav.active === row ? 'step' : undefined"
          :aria-label="'定位 ' + fields.label(row)"
          :title="[fields.label(row), fields.expression(row)].filter(Boolean).join('\n')"
          @click="visit(row)"
        >
          <code class="name">{{ fields.label(row) }}</code>
        </button>
      </template>
    </nav>
    <span v-else class="name hint">
      {{ fields.links.length ? '点击字段追踪路径，或按 ⌘F 搜索' : emptyHint || '暂无可确认的字段关系' }}
    </span>
    <button
      v-if="nav.active"
      class="link clear"
      aria-label="清除高亮"
      title="清除高亮 (Esc)"
      @click="nav.clear"
    >
      <X />
      <span>清除高亮</span>
    </button>
    <button
      ref="keysButton"
      class="icon"
      title="字段导航快捷键"
      aria-label="字段导航快捷键"
      @click="panel = 'keys'"
    >
      <Keyboard />
    </button>
  </div>

  <Modal v-if="nav.choice" :title="title" :width="422" @close="dismiss">
    <div class="chooser" @keydown="optionKeys">
      <div class="caption">
        <code class="name">{{ nav.active && fields.label(nav.active) }}</code>
        <small>{{ nav.choice.routes.length }} 个目标</small>
      </div>
      <input
        v-if="nav.choice.routes.length > 7"
        v-model="search"
        aria-label="筛选目标字段"
        placeholder="搜索对象或字段"
        autofocus
        @keydown.enter.prevent="options.length && choose(options[0])"
      />
      <div class="choices">
        <button
          v-for="(route, i) in options"
          :key="i"
          :autofocus="i === 0 && nav.choice.routes.length <= 7"
          :aria-label="'跳转到 ' + fields.label(route.at(-1)!)"
          @click="choose(route)"
        >
          <span class="choice-text">
            <strong>{{ fields.label(route.at(-1)!) }}</strong>
            <code>
              {{ fields.expression(route.at(-1)!) || (route.at(-1)!.pending ? '来源待定' : '源字段') }}
            </code>
          </span>
          <small v-if="nav.choice.far">{{ route.length - 1 }} 步</small>
          <ArrowUpRight />
        </button>
        <p v-if="!options.length">没有匹配的字段</p>
      </div>
    </div>
  </Modal>
  <Modal v-if="panel === 'steps'" title="沿途表达式" :width="540" @close="dismiss">
    <div class="steps">
      <template v-for="(row, i) in [...nav.path, ...other]" :key="i">
        <strong v-if="i === nav.path.length" class="branches">其他关联字段</strong>
        <div class="step" :class="{ current: nav.active === row }">
          <span class="index">{{ i < nav.path.length ? i + 1 : '·' }}</span>
          <div class="choice-text">
            <button class="link" :aria-label="'查看 ' + fields.label(row)" @click="visit(row)">
              {{ fields.label(row) }}
              <ArrowUpRight />
            </button>
            <code>
              {{
                fields.expression(row) ||
                (row.pending ? '来源待定' : row.name === '*' ? '通配符未展开' : '源字段')
              }}
            </code>
          </div>
        </div>
      </template>
    </div>
  </Modal>
  <Modal v-if="panel === 'keys'" title="字段导航快捷键" :width="340" @close="dismiss">
    <div class="keys" v-for="[action, shortcut] in shortcuts" :key="action">
      {{ action }}
      <kbd>{{ shortcut }}</kbd>
    </div>
  </Modal>
</template>

<style scoped>
.tools,
.navigation,
.trail,
.caption,
.step,
.keys {
  display: flex;
  align-items: center;
}
.tools {
  margin-left: auto;
  flex: none;
  gap: 2px;
}
.tools button,
.navigation button {
  font-size: 11px;
  height: 25px;
  padding: 0 6px;
  flex: none;
  gap: 4px;
}
.tools button[aria-pressed='true'],
.trail button[aria-current] {
  background-color: var(--select);
  color: var(--blue);
  font-weight: 600;
}
.tools svg,
.navigation svg,
.chooser svg,
.steps svg {
  width: 14px;
  height: 14px;
}
.divider {
  margin: 0 4px;
  flex: none;
}
.navigation {
  flex: 0 0 100%;
  min-width: 0;
  gap: 2px;
  padding-top: 3px;
  border-top: 1px solid var(--line);
}
.trail,
.hint {
  flex: 1;
  min-width: 0;
}
.hint {
  padding-left: 4px;
}
.trail {
  overflow: auto;
  scrollbar-width: none;
}
.trail::-webkit-scrollbar {
  display: none;
}
.trail button {
  max-width: min(88%, 230px);
  color: var(--fg);
}
.trail code,
.choice-text code,
.caption code {
  font-family: var(--mono);
}
.caption,
.keys {
  justify-content: space-between;
  gap: 10px;
}
.caption {
  padding-bottom: 10px;
  font-size: 12px;
}
.chooser small {
  flex: none;
}
.chooser input {
  margin-bottom: 8px;
}
.choices,
.steps {
  overflow: auto;
  max-height: 57vh;
}
.choices button {
  width: 100%;
  text-align: left;
  justify-content: flex-start;
  padding: 10px;
  border-bottom: 1px solid var(--line);
}
.choices button:focus-visible {
  background: var(--select);
}
.choices p {
  text-align: center;
  color: var(--sub);
}
.choice-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 4px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.choice-text code {
  color: var(--sub);
  font-size: 12px;
  user-select: text;
  -webkit-user-select: text;
  white-space: pre-wrap;
}
.step {
  gap: 10px;
  align-items: flex-start;
  padding: 10px;
  border-radius: 7px;
}
.step.current {
  background: var(--select);
}
.step button {
  padding: 0;
  white-space: normal;
  text-align: left;
  align-self: flex-start;
  overflow-wrap: anywhere;
  font-weight: 600;
}
.index {
  font: 11px/19px var(--mono);
  color: var(--sub);
  min-width: 19px;
  background: var(--surface);
  text-align: center;
  border-radius: 5px;
  border: 1px solid var(--line);
}
.branches {
  display: block;
  font-size: 12px;
  margin-top: 8px;
  border-top: 1px solid var(--line);
  padding: 12px 10px 3px;
}
.keys {
  padding: 8px 0;
}
.keys kbd {
  font: 13px var(--mono);
  color: var(--sub);
}
@container (max-width: 615px) {
  .tools button span,
  .clear span {
    display: none;
  }
}
</style>
