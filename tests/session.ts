import type { Page } from '@playwright/test'
import type { Kind, Request } from '../src/types'

// Intercept desktop commands in the isolated Playwright page only.
export async function connectTestSession(
  page: Page,
  run: (request: Request, database: string) => unknown,
  kind: Kind = 'mysql',
  databases = ['main'],
) {
  await page.exposeFunction('runTestCommand', run)
  await page.addInitScript(
    ({ kind, databases }) => {
      const profile = {
        id: 'test-' + kind,
        name: '测试连接',
        kind,
        host: 'db.test',
        port: kind === 'postgres' ? 5432 : 3306,
        user: 'tester',
        database: 'main',
        remember: true,
        tls: true,
        color: '',
      }
      localStorage.setItem('helios.profiles', JSON.stringify([profile]))
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' } },
          transformCallback: () => 1,
          invoke: async (
            command: string,
            args: { request: Request; database: string; content?: string },
          ) => {
            if (command.startsWith('plugin:') || ['ping', 'disconnect', 'save_secret'].includes(command))
              return
            if (command === 'connect')
              return { version: kind === 'postgres' ? '18' : '8.4', database: profile.database }
            if (command === 'save_text' && (window as any).saveTestFile)
              return (window as any).saveTestFile(args.content)
            if (command !== 'run') throw Error(command)
            if (args.request.action === 'databases') return databases.map((name) => [name])
            return (window as any).runTestCommand(args.request, args.database)
          },
        },
      })
    },
    { kind, databases },
  )
  await page.goto('/')
  await page.locator('.tree-row.root').click()
  await page.locator('.root .online').waitFor()
}
