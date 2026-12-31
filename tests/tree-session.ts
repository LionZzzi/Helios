import { type Page } from '@playwright/test'
import type { Request } from '../src/types'

export async function workspace(
  page: Page,
  kind: 'postgres' | 'mysql',
  answer: (r: Request, db: string) => unknown,
  readOnly = false,
  productionDatabases: string[] = [],
) {
  await page.exposeFunction('answer', answer)
  await page.addInitScript(
    ({ kind, readOnly, productionDatabases }) => {
      const profile = {
        id: 'fixture',
        kind,
        name: '开发',
        host: 'db.test',
        port: kind === 'mysql' ? 3306 : 5432,
        user: 'tester',
        database: 'shop',
        remember: true,
        tls: true,
        color: '',
        readOnly,
        productionDatabases,
      }
      localStorage.setItem('helios.profiles', JSON.stringify([profile]))
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: () => 1,
          invoke: async (cmd: string, a: any) => {
            if (cmd === 'connect') return { database: 'shop', version: kind === 'mysql' ? '8.4' : '18' }
            if (cmd === 'save_text' || cmd === 'export_table') return (window as any).captureExport(a)
            if (cmd !== 'run') return
            if (a.request.action === 'databases') return [['shop'], ['other']]
            if (a.request.action === 'schemas') return [['public'], ['archive']]
            if (a.request.action === 'catalog') return []
            return (window as any).answer(a.request, a.database)
          },
        },
      })
    },
    { kind, readOnly, productionDatabases },
  )
  await page.goto('/')
  const tree = page.locator('.tree')
  await tree.locator('.root').click()
  if (kind === 'postgres') await tree.getByText('public', { exact: true }).click()
  return (name: string) => tree.getByText(name, { exact: true })
}
