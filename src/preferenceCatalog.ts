import {
  Palette,
  CodeXml,
  Table2,
  Cable,
  History,
  ShieldCheck,
  Keyboard,
  type LucideIcon,
} from '@lucide/vue'
import { actions, actionNames, shortcuts, formatShortcut } from './shortcuts'
import {
  fonts,
  zoomLevels,
  pageSizes,
  batchSizes,
  timeouts,
  historyLimits,
  type PreferenceKey,
} from './preferences'

export type Field = {
  key: PreferenceKey
  title: string
  hint: string
  keywords?: string
  options?: readonly (number | string)[]
  labels?: Record<string, string>
  range?: [number, number]
  unit?: string
}
type Category = {
  title: string
  icon: LucideIcon
  groups: { title: string; fields: Field[] }[]
}

export const categories: Category[] = [
  {
    title: '外观',
    icon: Palette,
    groups: [
      {
        title: '界面',
        fields: [
          {
            key: 'theme',
            title: '主题',
            hint: '控制窗口、编辑器和数据网格的配色。',
            keywords: '深色 浅色 跟随系统 暗色 dark',
          },
          {
            key: 'zoom',
            title: '界面缩放',
            hint: '按比例调整文字、图标和控件。',
            options: zoomLevels,
            unit: '%',
          },
        ],
      },
      {
        title: '编辑器字体',
        fields: [
          {
            key: 'editorFont',
            title: '等宽字体',
            hint: '未安装的字体会回退到系统等宽字体。',
            options: Object.keys(fonts),
            labels: fonts,
          },
          {
            key: 'editorSize',
            title: '字号',
            hint: '应用后更新已打开的 SQL 编辑器。',
            range: [10, 26],
            unit: 'px',
          },
        ],
      },
    ],
  },
  {
    title: 'SQL 编辑器',
    icon: CodeXml,
    groups: [
      {
        title: '查询页',
        fields: [
          { key: 'lineNumbers', title: '显示行号', hint: '在编辑器左侧标记每一行。' },
          { key: 'wrapLines', title: '自动换行', hint: '长行随编辑区宽度折行，保留 SQL 原文。' },
          {
            key: 'autocomplete',
            title: '自动补全',
            hint: '输入时显示候选项。关闭后仍可用 Ctrl + 空格调用。',
            keywords: '提示 completion',
          },
          {
            key: 'sqlDiagnostics',
            title: 'SQL 实时纠错',
            hint: '标出常见语法问题、未找到的名称和歧义字段。按 F2 定位下一处。',
            keywords: '诊断 检查 语义 错误 lint',
          },
          {
            key: 'sqlHover',
            title: '悬停显示字段与表信息',
            hint: '显示类型、备注与定义入口。关闭后仍可按 F12 跳转定义。',
            keywords: '提示 跳转定义 hover',
          },
        ],
      },
      {
        title: 'SQL 格式化',
        fields: [
          {
            key: 'indent',
            title: '缩进宽度',
            hint: '用于编辑器缩进和格式化。',
            options: [2, 4, 8],
            unit: ' 个空格',
          },
          {
            key: 'keywordCase',
            title: '关键字大小写',
            hint: '点击「格式化 SQL」时转换。',
            options: ['upper', 'lower', 'preserve'],
            labels: { upper: '大写', lower: '小写', preserve: '保持原样' },
          },
        ],
      },
      {
        title: '新查询页的参数规则',
        fields: [
          { key: 'named', title: '命名参数', hint: ':name，同名参数共用一个值。' },
          { key: 'native', title: '原生参数', hint: 'MySQL 使用 ?，PostgreSQL 使用 $1、$2。' },
          { key: 'braces', title: '大括号参数', hint: '识别 ${name}。' },
          { key: 'brackets', title: '方括号参数', hint: '识别 [$name]。' },
        ],
      },
    ],
  },
  {
    title: '数据与结果',
    icon: Table2,
    groups: [
      {
        title: '表数据页',
        fields: [
          {
            key: 'tablePageSize',
            title: '打开表时每页行数',
            hint: '仅在新打开表时生效，单表默认值优先。',
            options: pageSizes,
            unit: ' 行',
            keywords: '分页 page size',
          },
        ],
      },
      {
        title: '查询结果',
        fields: [
          {
            key: 'queryBatchSize',
            title: '查询结果每批行数',
            hint: '分批读取的目标行数，下次获取生效。',
            options: batchSizes,
            unit: ' 行',
            keywords: '分页 batch size',
          },
          {
            key: 'queryAutoFetch',
            title: '自动加载下一批',
            hint: '向下滚动接近底部时，继续获取查询结果。',
          },
        ],
      },
      {
        title: '网格显示',
        fields: [
          { key: 'stripes', title: '隔行底色', hint: '使用交替的背景色区分相邻行。' },
          {
            key: 'nullLabel',
            title: 'NULL 显示格式',
            hint: '只改变网格显示，不影响复制、导出或写入。',
            options: ['NULL', '∅', '(空值)'],
          },
        ],
      },
    ],
  },
  {
    title: '连接',
    icon: Cable,
    groups: [
      {
        title: '全局默认值 · 下次连接或重连时生效',
        fields: timeouts.map(([key, title, min, max, hint]) => ({
          key,
          title,
          hint,
          range: [min, max],
          unit: '秒',
          keywords: 'timeout',
        })),
      },
    ],
  },
  {
    title: '历史与恢复',
    icon: History,
    groups: [
      {
        title: '执行历史',
        fields: [
          {
            key: 'keepHistory',
            title: '在本机保留历史',
            hint: '关闭后移除本机保存的执行记录，本次会话仍可查看。',
          },
          {
            key: 'historyLimit',
            title: '最多保留记录',
            hint: '仅保留最近的执行记录，超出部分从最早的开始移除。',
            options: historyLimits,
            unit: ' 条',
          },
        ],
      },
      {
        title: '工作区',
        fields: [
          {
            key: 'keepDrafts',
            title: '重启时恢复标签和 SQL 草稿',
            hint: '关闭后删除本机草稿快照，已打开的查询仍可编辑。启动时不会自动连接或执行 SQL。',
          },
        ],
      },
    ],
  },
  {
    title: '快捷键',
    icon: Keyboard,
    groups: [
      {
        title: '工作区与查询页',
        fields: actions.map((key) => ({
          key,
          title: actionNames[key],
          hint: '默认 ' + formatShortcut(shortcuts[key]),
        })),
      },
    ],
  },
  {
    title: '安全',
    icon: ShieldCheck,
    groups: [
      {
        title: '额外确认',
        fields: [
          {
            key: 'previewReads',
            title: '执行前预览只读 SQL',
            hint: '在查询页运行普通读取语句前，核对目标和 SQL 原文。',
          },
          {
            key: 'confirmDelete',
            title: '删除行前确认',
            hint: '表数据页标记现有行删除前再次询问。实际写入仍需预览并提交。',
          },
        ],
      },
    ],
  },
]

export const fields = categories.flatMap((category, index) =>
  category.groups.flatMap((group) =>
    group.fields.map((field) => ({
      ...field,
      index,
      category: category.title,
      group: group.title,
      search: [category.title, group.title, field.title, field.hint, field.key, field.keywords]
        .join(' ')
        .toLowerCase(),
    })),
  ),
)
