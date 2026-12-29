import type { Page } from '@playwright/test'
import type { Request } from '../src/types'

// Intercept desktop commands in the isolated Playwright page only.
export async function connectTestSession(page: Page, run: (request: Request) => unknown) {
  await page.exposeFunction('runTestCommand', run)
  await page.addInitScript(() => {
    const profile = {
      id: 'test-mysql',
      name: '测试连接',
      kind: 'mysql',
      host: 'db.test',
      port: 3306,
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
        invoke: async (command: string, args: { request: Request }) => {
          if (command.startsWith('plugin:') || ['ping', 'disconnect', 'save_secret'].includes(command))
            return
          if (command === 'connect') return { version: '8.4', database: profile.database }
          if (command !== 'run') throw Error(command)
          if (args.request.action === 'databases') return [[profile.database]]
          if (args.request.action === 'catalog') return []
          return (window as any).runTestCommand(args.request)
        },
      },
    })
  })
  await page.goto('/')
  await page.locator('.tree-row.root').click()
  await page.locator('.root .online').waitFor()
}
