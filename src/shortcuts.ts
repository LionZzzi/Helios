export const shortcuts = {
  newConnectionKey: 'Mod-n',
  newQueryKey: 'Mod-t',
  openFileKey: 'Mod-o',
  closeTabKey: 'Mod-w',
  sidebarKey: 'Mod-b',
  libraryKey: 'Mod-Shift-l',
  historyKey: 'Mod-Shift-h',
  settingsKey: 'Mod-,',
  executeKey: 'Mod-Enter',
  executeAllKey: 'Mod-Shift-Enter',
}
export type Shortcut = keyof typeof shortcuts
export const actions = Object.keys(shortcuts) as Shortcut[]
export const actionNames: Record<Shortcut, string> = {
  newConnectionKey: '新建连接',
  newQueryKey: '新建查询',
  openFileKey: '打开 SQL 文件',
  closeTabKey: '关闭当前标签',
  sidebarKey: '切换连接栏',
  libraryKey: 'SQL 库',
  historyKey: '执行历史',
  settingsKey: '全局设置',
  executeKey: '运行选中内容或当前语句',
  executeAllKey: '执行全部 SQL',
}
export function isShortcut(key: string): key is Shortcut {
  return Object.hasOwn(shortcuts, key)
}
export function formatShortcut(code: string) {
  const mac = navigator.platform.startsWith('Mac')
  const tokens = code.split('-')
  return tokens
    .map((token) => {
      if (token === 'Mod') return mac ? '⌘' : 'Ctrl'
      if (token === 'Shift') return mac ? '⇧' : 'Shift'
      if (token === 'Enter') return mac ? '↵' : 'Enter'
      return token.toUpperCase()
    })
    .join(mac ? '' : '+')
}
export function shortcutCode(event: KeyboardEvent) {
  if (event.metaKey === event.ctrlKey || event.altKey || event.isComposing) return ''
  const key = event.key === 'Enter' ? 'Enter' : event.key.toLowerCase()
  if (!/^(?:[a-z0-9,]|Enter)$/.test(key)) return ''
  return (event.shiftKey ? 'Mod-Shift-' : 'Mod-') + key
}
export function ariaShortcut(code: string) {
  const suffix = code
    .split('-')
    .slice(1)
    .map((key) => (key.length === 1 ? key.toUpperCase() : key))
    .join('+')
  return 'Meta+' + suffix + ' Control+' + suffix
}
export function assignable(code: string) {
  // Leave clipboard, undo, search, save, window and app commands to their owners.
  return (
    /^Mod-(?:Shift-)?(?:[a-z0-9,]|Enter)$/.test(code) &&
    !/^Mod-(?:Shift-)?[acfvxszyq]$/.test(code) &&
    !['Mod-h', 'Mod-m', 'Mod-Shift-q'].includes(code)
  )
}
export function conflict(bindings: typeof shortcuts, key: Shortcut) {
  return actions.find((k) => k !== key && bindings[k] === bindings[key])
}
