<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  GripVertical,
  Info,
  KeyRound,
  Link2,
  Map as MapIcon,
  Minus,
  Plus,
  Scan,
  Table2,
  StickyNote,
} from '@lucide/vue'
import {
  arrange,
  cardWidth,
  notation,
  place,
  route,
  rowHeight,
  type Card,
  type Mode,
  type Point,
} from '../er/layout'
import { qualified, type Entity, type Field, type Relation } from '../er/model'
import { useViewport } from '../lineage/viewport'
import OverviewMap from './OverviewMap.vue'
import { exportSvg } from '../er/svg'

const props = defineProps<{
  tables: Entity[]
  links: Relation[]
  notes: Record<string, string>
  mode: Mode
  selection: string
  field: string
  relation?: Relation
  qualify: boolean
}>()
const positions = defineModel<Record<string, Point>>('positions', { required: true })
const emit = defineEmits<{
  pick: [table?: Entity, column?: string]
  inspect: [relation: Relation]
  open: [table: Entity]
}>()
const automatic = computed(() => arrange(props.tables, props.links, props.mode, props.notes))
const graph = computed(() => route(place(automatic.value, positions.value), props.links))
const preview = ref('')
const hovered = computed(() => preview.value && props.links.find((r) => r.id === preview.value))
const legend = ref(false)
const highlight = computed(() => {
  const id = preview.value || props.relation?.id
  const touched = new Set<string>()
  const fields = new Set<Field>()
  const active = new Set<string>()
  for (const r of props.links) {
    if (id ? r.id !== id : r.from.id !== props.selection && r.to.id !== props.selection) continue
    if (
      !id &&
      props.field &&
      !r.pairs.some(
        ([a, b]) =>
          (r.from.id === props.selection && a === props.field) ||
          (r.to.id === props.selection && b === props.field),
      )
    )
      continue
    touched.add(r.from.id)
    touched.add(r.to.id)
    active.add(r.id)
    for (const [a, b] of r.pairs) {
      fields.add(r.from.fields.get(a)!)
      fields.add(r.to.fields.get(b)!)
    }
  }
  return { touched, fields, active }
})
const wires = computed(() =>
  graph.value.wires
    .map((w, i) => ({ ...w, i, active: highlight.value.active.has(w.relation.id) }))
    .sort((a, b) => Number(a.active) - Number(b.active)),
)
const { canvas, view, size, fitScale, frame, manual, scaleAt, wheel, startPan, pan, key, keepVisible } =
  useViewport(48, fit, zoom, resizeView)
let overview = false
const map = ref<boolean>()
const showMap = computed(
  () =>
    map.value ??
    (view.scale * graph.value.width > size.width || view.scale * graph.value.height > size.height - 48),
)
// Large diagrams keep all their geometry for navigation and SVG export,
// while WebKit only creates field buttons near the viewport.
const drawn = computed(() => {
  const cards = graph.value.cards
  if (cards.length < 80) return cards
  const nearby = (p: number, length: number, shift: number, limit: number) =>
    (p + length) * view.scale + shift >= -100 && p * view.scale + shift <= limit + 100
  return cards.filter(
    (c) => nearby(c.x, cardWidth, view.x, size.width) && nearby(c.y, c.height, view.y, size.height),
  )
})
function fit() {
  overview = true
  resizeView()
}
function resizeView() {
  const g = graph.value
  const scale = fitScale(g)
  // Preserve readable field labels on a small screen. The explicit fit
  // action always includes every card, even on a very large schema.
  if (overview || scale >= 0.79) {
    frame(g)
    view.x -= g.x * view.scale
    view.y -= g.y * view.scale
    return
  }
  frame(g, 0.83)
  const anchor = g.cards.find((c) => c.table.id === props.selection)
  const wire = props.relation && g.wires.find((w) => w.relation.id === props.relation?.id)
  function offset(center: number, start: number, length: number, available: number) {
    if (length * view.scale <= available) return (available - length * view.scale) / 2 - start * view.scale
    return Math.max(
      available - (start + length) * view.scale,
      Math.min(-start * view.scale, available / 2 - center * view.scale),
    )
  }
  const cx = wire ? (wire.start.x + wire.end.x) / 2 : anchor ? anchor.x + cardWidth / 2 : g.x
  const cy = wire
    ? (wire.start.y + wire.end.y) / 2
    : anchor
      ? anchor.y + Math.min(anchor.height / 2, 160)
      : g.y
  view.x = Math.round(offset(cx, g.x, g.width, size.width))
  view.y = Math.round(offset(cy, g.y, g.height, size.height - 48))
}
function zoom(scale: number, x?: number, y?: number) {
  scaleAt(Math.max(Math.min(0.25, fitScale(graph.value)), Math.min(scale, 2.5)), x, y)
}
function locate(t: Entity, column?: string) {
  const c = graph.value.cards.find((c) => c.table.id === t.id)
  if (!c) return
  if (view.scale < 0.85) zoom(1)
  manual()
  view.x = Math.round(size.width / 2 - (c.x + cardWidth / 2) * view.scale)
  const center = column ? c.ports.get(column) : undefined
  view.y = Math.round(
    (size.height - 48) / 2 -
      (c.y + (center ?? Math.min(c.height / 2, (size.height - 80) / view.scale / 2))) * view.scale,
  )
}
async function arrangeCards() {
  positions.value = {}
  await nextTick()
  fit()
}
function reveal(e: FocusEvent, c: Card, f?: Field) {
  if (!(e.target as HTMLElement).matches(':focus-visible')) return
  const offset = f ? c.ports.get(f.name)! - rowHeight / 2 : 0
  keepVisible(c.x, c.y + offset, cardWidth, f ? rowHeight : c.header)
}
watch(automatic, () => {
  preview.value = ''
  overview = false
  resizeView()
})
let panOrigin: Point | undefined
function beginPan(e: PointerEvent) {
  panOrigin = { x: e.clientX, y: e.clientY }
  startPan(e)
}
function deselect(e: MouseEvent) {
  if (panOrigin && Math.hypot(e.clientX - panOrigin.x, e.clientY - panOrigin.y) < 4) emit('pick')
}
let drag: { x: number; y: number; left: number; top: number; moved: boolean } | undefined
function begin(e: PointerEvent, c: Card) {
  if (e.button || !e.isPrimary) return
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  drag = { x: e.clientX, y: e.clientY, left: c.x, top: c.y, moved: false }
}
function move(e: PointerEvent, c: Card) {
  if (!drag || !(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) return
  const dx = e.clientX - drag.x,
    dy = e.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 4) return
  const before = drag.moved
    ? positions.value
    : Object.fromEntries(graph.value.cards.map(({ table, x, y }) => [table.id, { x, y }]))
  drag.moved = true
  manual()
  positions.value = {
    ...before,
    [c.table.id]: {
      x: Math.round(drag.left + dx / view.scale),
      y: Math.round(drag.top + dy / view.scale),
    },
  }
}
function click(e: MouseEvent, t: Entity) {
  if (!e.detail || !drag?.moved) emit('pick', t)
  drag = undefined
}
function fieldTitle(f: Field) {
  return [
    f.name,
    f.type,
    f.pk && '主键',
    f.unique && '唯一索引列',
    f.fk && '外键',
    f.virtual && '虚拟关系',
    f.nullable ? '允许空值' : '非空',
    f.comment,
  ]
    .filter(Boolean)
    .join(' · ')
}
function dropAt(event: DragEvent, t: Entity) {
  const rect = canvas.value?.getBoundingClientRect()
  if (!rect) return
  const before = { ...view }
  const positions = Object.fromEntries(graph.value.cards.map(({ table, x, y }) => [table.id, { x, y }]))
  positions[t.id] = {
    x: Math.round((event.clientX - rect.left - view.x) / view.scale - cardWidth / 2),
    y: Math.round((event.clientY - rect.top - view.y) / view.scale - 18),
  }
  return {
    positions,
    restore() {
      manual()
      Object.assign(view, before)
      keepVisible(positions[t.id].x, positions[t.id].y, cardWidth, 38)
    },
  }
}
defineExpose({ locate, dropAt, arrange: arrangeCards, svg: () => exportSvg(graph.value, props.qualify) })
</script>
<template>
  <div class="er-viewport" @keydown.esc="legend = false">
    <div
      class="canvas"
      ref="canvas"
      aria-label="ER 画布"
      role="region"
      tabindex="0"
      :style="{ backgroundPosition: view.x + 'px ' + view.y + 'px' }"
      @wheel.prevent="wheel"
      @pointerdown="beginPan"
      @pointermove="pan"
      @keydown="key"
      @click.self="deselect"
    >
      <div
        class="world"
        :style="{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')' }"
      >
        <svg
          class="edges"
          :style="{
            left: graph.x + 'px',
            top: graph.y + 'px',
            width: graph.width + 'px',
            height: graph.height + 'px',
          }"
          :viewBox="[graph.x, graph.y, graph.width, graph.height].join(' ')"
        >
          <g
            v-for="w in wires"
            :key="w.i"
            class="wire"
            :class="{
              virtual: w.relation.virtual,
              active: w.active,
              dim: highlight.active.size && !w.active,
            }"
            @pointerenter="preview = w.relation.id"
            @pointerleave="preview = ''"
            @pointerdown.stop
            @click.stop="emit('inspect', w.relation)"
            @keydown.enter.prevent="emit('inspect', w.relation)"
            @keydown.space.prevent="emit('inspect', w.relation)"
            role="button"
            :aria-label="'关系 ' + w.relation.name"
            tabindex="0"
          >
            <title>
              {{ w.relation.name }} · {{ qualified(w.relation.from) }} → {{ qualified(w.relation.to) }}
            </title>
            <path class="hit" :d="w.d" />
            <path class="stroke" :d="w.d" />
            <g
              v-for="(p, i) in [w.start, w.end]"
              :key="i"
              :transform="'translate(' + p.x + ' ' + p.y + ') scale(' + p.direction + ' 1)'"
            >
              <path :d="notation(p.cardinality)" />
              <circle v-if="p.cardinality.startsWith('0')" cx="17" cy="0" r="4" />
            </g>
          </g>
        </svg>
        <article
          v-for="c in drawn"
          :key="c.table.id"
          class="entity"
          :aria-label="qualified(c.table)"
          :style="{ left: c.x + 'px', top: c.y + 'px', width: cardWidth + 'px', height: c.height + 'px' }"
          :class="{ selected: selection === c.table.id, related: highlight.touched.has(c.table.id) }"
        >
          <button
            class="caption"
            :style="{ height: c.header + 'px' }"
            :title="
              [qualified(c.table), c.table.comment, notes[c.table.id], '拖动调整位置，双击查看结构']
                .filter(Boolean)
                .join('\n')
            "
            :aria-label="'表 ' + qualified(c.table)"
            :aria-pressed="selection === c.table.id && !field && !relation"
            @pointerdown.stop="begin($event, c)"
            @pointermove="move($event, c)"
            @pointercancel="drag = undefined"
            @click.stop="click($event, c.table)"
            @dblclick="emit('open', c.table)"
            @focus="reveal($event, c)"
          >
            <span class="line title-row">
              <Table2 class="table-icon" />
              <strong class="name">
                <span v-if="qualify" class="schema">{{ c.table.schema }}.</span>
                {{ c.table.name }}
              </strong>
              <small>{{ c.table.fields.size }}</small>
              <GripVertical class="grip" />
            </span>
            <span v-if="c.note" class="name note">
              <StickyNote v-if="notes[c.table.id]" class="amber" />
              {{ c.note }}
            </span>
          </button>
          <button
            v-for="f in c.rows"
            :key="f.name"
            class="column"
            :style="{ height: rowHeight + 'px' }"
            :class="{ lit: highlight.fields.has(f), chosen: selection === c.table.id && field === f.name }"
            :aria-label="'字段 ' + qualified(c.table) + '.' + f.name"
            :title="fieldTitle(f)"
            @click.stop="emit('pick', c.table, f.name)"
            @focus="reveal($event, c, f)"
          >
            <span class="badges">
              <KeyRound v-if="f.pk || f.unique" :class="f.pk ? 'amber' : 'green'" />
              <Link2 v-if="f.fk || f.virtual" :class="f.fk ? 'blue' : 'violet'" />
            </span>
            <span class="name col-name">{{ f.name }}</span>
            <span class="name type">{{ f.type }}</span>
            <i :class="{ required: !f.nullable }" />
          </button>
        </article>
      </div>
    </div>
    <div v-if="hovered" class="wire-label name">
      {{ hovered.virtual ? '虚拟关系' : '外键' }} · {{ hovered.name }}　
      {{ hovered.pairs.map(([a, b]) => a + ' → ' + b).join('，') }}
    </div>
    <OverviewMap
      v-if="showMap"
      label="ER 小地图"
      :graph
      :size
      :view
      @move="
        (x, y) => {
          manual()
          view.x = x
          view.y = y
        }
      "
      @hide="map = false"
    >
      <path v-for="w in wires" :key="w.i" :d="w.d" fill="none" stroke="var(--sub)" />
      <rect
        v-for="c in graph.cards"
        :key="c.table.id"
        :x="c.x"
        :y="c.y"
        :width="cardWidth"
        :height="c.height"
        :class="{ selected: selection === c.table.id, related: highlight.touched.has(c.table.id) }"
      />
    </OverviewMap>
    <div v-if="legend" class="notation">
      <strong>连线端点</strong>
      <div
        class="line"
        v-for="(label, code) in {
          '1': '恰好一条',
          '0..1': '零或一条',
          '0..N': '零或多条',
          '?': '基数未知',
        }"
        :key="code"
      >
        <svg viewBox="0 0 36 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M2 1 V15 M2 8 H35" />
          <path :d="notation(code)" transform="translate(2 8)" />
          <circle v-if="code.startsWith('0')" cx="19" cy="8" r="4" fill="var(--raised)" />
        </svg>
        {{ label }}
      </div>
      <div class="line">
        <KeyRound class="green" />
        唯一索引列
      </div>
      <div class="line">
        <Link2 class="violet" />
        紫色虚线为虚拟关系
      </div>
    </div>
    <button
      class="legend line"
      title="关系图例"
      aria-label="关系图例"
      :aria-expanded="legend"
      @click="legend = !legend"
    >
      <KeyRound class="amber" />
      主键
      <Link2 class="blue" />
      外键
      <i class="required" />
      非空
      <Info />
    </button>
    <div class="controls line">
      <button class="icon" title="缩小" @click="zoom(view.scale / 1.2)"><Minus /></button>
      <button class="amount" title="实际大小" @click="zoom(1)">{{ Math.round(view.scale * 100) }}%</button>
      <button class="icon" title="放大" @click="zoom(view.scale * 1.2)"><Plus /></button>
      <span />
      <button class="icon" title="适应画布 (0)" @click="fit"><Scan /></button>
      <button
        class="icon"
        title="小地图"
        :aria-pressed="showMap"
        :class="{ blue: showMap }"
        @click="map = !showMap"
      >
        <MapIcon />
      </button>
    </div>
  </div>
</template>
<style scoped>
.er-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  container-type: inline-size;
  --paper: color-mix(in srgb, var(--window) 55%, var(--surface));
}
.canvas {
  position: absolute;
  inset: 0;
  overflow: clip;
  touch-action: none;
  cursor: grab;
  outline: none;
  background-color: var(--paper);
  background-image: radial-gradient(
    color-mix(in srgb, var(--sub) 21%, transparent) 0.8px,
    transparent 0.9px
  );
  background-size: 18px 18px;
}
.canvas:active {
  cursor: grabbing;
}
.canvas:focus-visible {
  box-shadow: inset 0 0 0 2px var(--blue);
}
.world {
  position: absolute;
  transform-origin: 0 0;
  left: 0;
  top: 0;
}
.wire-label,
.notation {
  position: absolute;
  background: var(--raised);
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 12px;
  pointer-events: none;
}
.wire-label {
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 94%;
  font-family: var(--mono);
}
.notation {
  bottom: 48px;
  left: 10px;
  padding: 12px 15px;
}
.notation .line {
  margin-top: 7px;
}
.notation svg {
  width: 36px;
}
.edges {
  position: absolute;
  overflow: visible;
  pointer-events: none;
}
.wire {
  stroke: color-mix(in srgb, var(--sub) 60%, #7191be);
  stroke-width: 1.65;
  fill: none;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.wire .hit {
  stroke: transparent;
  stroke-width: 15;
  pointer-events: stroke;
  cursor: pointer;
  vector-effect: non-scaling-stroke;
}
.wire.active,
.wire:focus-visible {
  stroke: var(--blue);
  stroke-width: 2.3;
  outline: none;
}
.wire.virtual {
  stroke: var(--violet);
}
.wire.virtual .stroke {
  stroke-dasharray: 6 5;
}
.wire.dim {
  opacity: 0.38;
}
.wire circle {
  fill: var(--paper);
}
.entity {
  position: absolute;
  border-radius: 10px;
  background: var(--raised);
  box-shadow:
    0 0 0 1px var(--strong),
    0 2px 5px #121d3612,
    0 7px 18px #121d3607;
  overflow: hidden;
  cursor: default;
}
.related {
  box-shadow:
    0 0 0 1.5px color-mix(in srgb, var(--blue) 55%, var(--line)),
    0 3px 10px #121d3614;
}
.entity.selected {
  z-index: 1;
  box-shadow:
    0 0 0 2px var(--blue),
    0 4px 18px #326ddd20;
}
.caption,
.column {
  width: 100%;
  border-radius: 0;
  justify-content: flex-start;
}
.caption {
  flex-direction: column;
  justify-content: center;
  align-items: stretch;
  gap: 1px;
  padding: 0 7px 0 12px;
  cursor: grab;
  background: color-mix(in srgb, var(--blue) 6%, var(--raised));
  border-bottom: 1px solid var(--line);
}
.caption:active {
  cursor: grabbing;
}
.title-row {
  gap: 8px;
}
.title-row strong {
  font: 600 13px var(--mono);
  flex: 1;
  text-align: left;
}
.title-row .schema {
  color: var(--sub);
  font-weight: 400;
}
.title-row small {
  font: 11px var(--mono);
}
.table-icon {
  color: color-mix(in srgb, var(--blue) 78%, var(--fg));
}
.grip {
  width: 13px;
  color: var(--muted);
  margin-left: -5px;
}
.selected .caption {
  background: color-mix(in srgb, var(--blue) 13%, var(--raised));
  color: var(--blue);
}
.note {
  display: block;
  text-align: left;
  padding: 0 0 0 24px;
  color: var(--sub);
  font-size: 11px;
}
.note svg {
  width: 12px;
  height: 12px;
  margin-right: 3px;
}
.column {
  gap: 7px;
  padding: 0 11px 0 8px;
  font: 12px var(--mono);
}
.column.lit,
.column:hover:not(:disabled) {
  background: color-mix(in srgb, var(--blue) 8%, var(--raised));
}
.column.chosen {
  background: var(--select);
  color: var(--blue);
}
.badges {
  display: flex;
  flex: none;
  justify-content: center;
  width: 20px;
  gap: 0;
}
.badges svg,
.legend svg {
  width: 13px;
  height: 13px;
  stroke-width: 2.2;
}
.badges svg + svg {
  margin-left: -3px;
}
.type {
  font-size: 11px;
  color: var(--sub);
  margin-left: auto;
  max-width: 42%;
  flex-shrink: 2;
}
i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  border: 1px solid var(--muted);
  flex: none;
}
.required {
  background: var(--sub);
  border-color: var(--sub);
}
.controls,
.legend {
  position: absolute;
  bottom: 10px;
  border: 1px solid var(--line);
  background: var(--raised);
  border-radius: 8px;
  padding: 3px;
  box-shadow: 0 1px 5px #0000000a;
  gap: 2px;
}
.controls {
  right: 10px;
}
.controls span {
  width: 1px;
  height: 14px;
  background: var(--line);
  margin: 0 4px;
}
.controls .amount {
  width: 46px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.legend {
  left: 10px;
  gap: 4px;
  color: var(--sub);
  font-size: 11px;
  height: 30px;
  padding-inline: 10px;
}
.legend svg:not(:first-child),
.legend i {
  margin-left: 6px;
}
@container (max-width:410px) {
  .legend {
    font-size: 0;
    gap: 0;
    padding-inline: 7px;
  }
  .legend > :not(:last-child) {
    display: none;
  }
  .legend > svg:last-child {
    margin: 0;
  }
}
</style>
