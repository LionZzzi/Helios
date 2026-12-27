<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Database,
  ShieldCheck,
  Sparkles,
  FilePlus2,
  Plus,
  History,
  Download,
  Search,
  FlaskConical,
  LoaderCircle,
} from '@lucide/vue'
import { version } from '../../package.json'
import { w, open, sample, newQuery, quickQuery, openSnippet, profileFor } from '../work'
import { demoId, type Snippet } from '../types'
import { displayName, subtitle } from '../profileDisplay'
import Engine from './Engine.vue'
import ImportConnections from './ImportConnections.vue'

const importing = ref(false)
const stats = computed(() => [
  { icon: Database, label: '连接', value: w.profiles.length },
  { icon: ShieldCheck, label: '已连接', value: w.profiles.filter((p) => w.online.has(p.id)).length },
  { icon: Sparkles, label: '数据库类型', value: new Set(w.profiles.map((p) => p.kind)).size },
])
const recent = computed(() => {
  const byId = new Map(w.profiles.map((p) => [p.id, p]))
  const ids = new Set([...w.recentIds, ...byId.keys()])
  return Array.from(ids)
    .flatMap((id) => byId.get(id) ?? [])
    .slice(0, 5)
})
const saved = computed(() =>
  [...w.library]
    .sort((a, b) => (b.openCount ?? 0) - (a.openCount ?? 0) || (b.lastOpened ?? 0) - (a.lastOpened ?? 0))
    .slice(0, 6),
)
function source(item: Snippet) {
  const p = profileFor(item.id)
  const name = item.id === demoId ? sample.name : p ? displayName(p) : item.id ? '连接已移除' : '未指定连接'
  return [name, item.db, item.schema, item.openCount ? '已打开 ' + item.openCount + ' 次' : '']
    .filter(Boolean)
    .join(' · ')
}
</script>

<template>
  <section class="home" aria-label="工作区概览">
    <div class="overview">
      <div class="stats" aria-label="连接统计">
        <div class="box stat" v-for="stat in stats" :key="stat.label">
          <div class="line">
            <component :is="stat.icon" />
            {{ stat.label }}
          </div>
          <strong>{{ stat.value }}</strong>
        </div>
      </div>

      <div class="middle">
        <section class="box quick">
          <h2>快速开始</h2>
          <button
            class="entry"
            v-for="p in recent"
            :key="p.id"
            :disabled="w.busy.has(p.id)"
            @click="quickQuery(p)"
          >
            <Engine :kind="p.kind" />
            <i class="accent" :style="{ backgroundColor: p.color || '#9ca3af' }" />
            <span class="text">
              <span class="name" :title="displayName(p)">{{ displayName(p) }}</span>
              <small class="name">{{ subtitle(p) }}</small>
            </span>
            <LoaderCircle v-if="w.busy.has(p.id)" class="spin sub" />
            <FilePlus2 v-else class="sub" />
          </button>
          <div class="empty" v-if="!recent.length">暂无连接</div>
        </section>
        <section class="box shortcuts">
          <h2>常用操作</h2>
          <div class="actions">
            <button title="新建连接 (⌘N)" @click="w.connection = {}">
              <Plus />
              新建连接
            </button>
            <button title="新建查询 (⌘T)" @click="newQuery()">
              <FilePlus2 />
              新建查询
            </button>
            <button title="执行历史 (⌘⇧H)" @click="w.panel = 'history'">
              <History />
              历史
            </button>
            <button @click="importing = true">
              <Download />
              导入连接
            </button>
            <div class="tip">
              <Search />
              在左侧展开连接，点击表名浏览数据，点击箭头查看字段。
            </div>
          </div>
        </section>
      </div>

      <section class="box saved-queries">
        <h2>
          <History />
          历史查询
        </h2>
        <button v-for="item in saved" :key="item.key" class="entry" @click="openSnippet(item)">
          <History class="sub" />
          <span class="text">
            <span class="name" :title="item.title">{{ item.title }}</span>
            <small class="name">{{ source(item) }}</small>
          </span>
          <FilePlus2 class="sub" />
        </button>
        <div v-if="!saved.length" class="empty">暂无 SQL 库记录</div>
      </section>

      <section class="box offline">
        <FlaskConical class="sub" />
        <div>
          <h3>离线演示</h3>
          <p>使用内存中的示例数据体验 SQL 查询和表格编辑，退出演示后数据会重置。</p>
          <div class="line">
            <code>helios_shop</code>
            <button :disabled="w.busy.has(demoId)" @click="open(sample)">
              <LoaderCircle v-if="w.busy.has(demoId)" class="spin" />
              {{ w.online.has(demoId) ? '返回演示' : '查看示例' }}
            </button>
          </div>
        </div>
      </section>

      <div class="about">
        <span>Helios v{{ version }}</span>
        <span>·</span>
        <button title="打开 SQL 库 (⌘⇧L)" @click="w.panel = 'library'">SQL 库</button>
      </div>
    </div>
    <ImportConnections v-if="importing" @close="importing = false" />
  </section>
</template>

<style scoped>
.home {
  flex: 1;
  min-height: 0;
  overflow: auto;
  container-type: inline-size;
}
.overview {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 24px;
  max-width: 1024px;
  width: 100%;
  min-height: 100%;
  margin: 0 auto;
  padding: 40px 32px;
  font-size: 14px;
  line-height: 20px;
}
.overview > * {
  flex-shrink: 0;
}
.box {
  min-width: 0;
  overflow: hidden;
  border-radius: 10px;
  border: 1px solid var(--line);
}
.stats,
.middle {
  display: grid;
  min-width: 0;
}
.stats {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.stat {
  padding: 12px 16px;
  background: var(--stripe);
}
.stat .line {
  color: var(--sub);
  font-size: 12px;
  line-height: 16px;
  gap: 8px;
}
.stat svg,
.tip svg {
  width: 14px;
  height: 14px;
}
.stat strong {
  display: block;
  margin-top: 8px;
  font-size: 24px;
  line-height: 32px;
  font-variant-numeric: tabular-nums;
}
.middle {
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 16px;
}
h2,
h3 {
  margin: 0;
  font: inherit;
  font-weight: 550;
}
h2 {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--line);
}
.entry {
  justify-content: flex-start;
  gap: 12px;
  width: 100%;
  padding: 12px 16px;
  border-radius: 0;
  text-align: left;
  font-weight: 500;
  line-height: 20px;
}
.entry + .entry {
  border-top: 1px solid var(--line);
}
.entry:hover:not(:disabled),
.actions button:hover {
  background: var(--chrome);
}
.text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.text small {
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
}
.accent {
  width: 4px;
  height: 20px;
  flex: none;
  border-radius: 4px;
}
.empty {
  padding: 32px 16px;
  color: var(--sub);
}
.actions {
  display: grid;
  gap: 4px;
  padding: 8px;
}
.actions button {
  justify-content: flex-start;
  gap: 8px;
  padding: 8px 12px;
  line-height: 20px;
}
.tip {
  margin-top: 8px;
  font-size: 12px;
  color: var(--sub);
  line-height: 20px;
  padding: 8px 12px;
  background: var(--stripe);
  border-radius: 6px;
}
.tip svg {
  margin-right: 5px;
  vertical-align: -2px;
}
.offline {
  padding: 16px 20px;
  display: flex;
  gap: 12px;
  align-items: flex-start;
  background: color-mix(in srgb, var(--stripe) 55%, var(--surface));
}
.offline > svg {
  margin-top: 2px;
}
.offline p {
  font-size: 12px;
  margin: 4px 0 8px;
  color: var(--sub);
}
.offline code {
  font: 11px/16px var(--mono);
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--strip);
}
.offline button,
.about button {
  font-size: inherit;
  padding: 0;
  line-height: inherit;
}
.offline button:hover,
.about button:hover {
  background: transparent;
  color: var(--fg);
  text-decoration: underline;
}
.offline .line {
  font-size: 12px;
  gap: 9px;
}
.about {
  font-size: 11px;
  color: var(--muted);
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  line-height: 16px;
}
@container (max-width:850px) {
  .overview {
    padding: 26px 20px;
    gap: 16px;
  }
  .middle {
    grid-template-columns: 1.1fr 0.9fr;
  }
}
@container (max-width:635px) {
  .middle {
    grid-template-columns: minmax(0, 1fr);
  }
  .overview {
    padding: 16px 12px;
    gap: 12px;
  }
  .stats {
    gap: 6px;
  }
  .stat {
    padding: 10px;
  }
  .stat .line {
    gap: 4px;
  }
  .stat strong {
    font-size: 21px;
    margin-top: 4px;
    line-height: 26px;
  }
  .empty {
    padding: 20px 16px;
  }
  .actions {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tip {
    grid-column: 1/-1;
  }
}
@container (max-width:420px) {
  .stat svg {
    display: none;
  }
  .stat .line {
    font-size: 11px;
  }
  .stat {
    padding: 8px;
  }
}
</style>
