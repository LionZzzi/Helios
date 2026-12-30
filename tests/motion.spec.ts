import { expect, test, type Locator } from '@playwright/test'
import { openLineage } from './lineage-input'
import { connectTestSession } from './session'

test.use({ reducedMotion: 'no-preference' })

test.afterEach(async ({ page }) => expect(await page.pageErrors()).toEqual([]))

// Seek the transition instead of assuming a particular frame rate on the test machine.
async function expectCollapse(toggle: Locator, selector: string, dimension: 'width' | 'height') {
  const { before, during } = await toggle.evaluate(
    async (button: HTMLElement, { selector, dimension }) => {
      const block = document.querySelector(selector)!
      const size = () => block.getBoundingClientRect()[dimension]
      const before = size()
      button.click()
      for (let i = 0; i < 6; i++) {
        await new Promise(requestAnimationFrame)
        const animations = block.getAnimations()
        if (!animations.length) continue
        for (const animation of animations) {
          animation.pause()
          animation.currentTime = Number(animation.effect!.getTiming().duration) / 2
        }
        const during = size()
        for (const animation of animations) animation.play()
        return { before, during }
      }
      throw Error('未发现收起动画 ' + selector)
    },
    { selector, dimension },
  )
  expect(during).toBeGreaterThan(0)
  expect(during).toBeLessThan(before)
}

test('收起连接栏时工作区跟随扩展，快速反向切换后宽度和焦点正常', async ({ page }) => {
  await page.goto('/')
  const toggle = page.getByRole('button', { name: '数据库连接', exact: true })
  const workspace = page.getByLabel('工作区', { exact: true })
  const initial = (await workspace.boundingBox())!.width
  await expectCollapse(toggle, '.panel-slot:has(#connections)', 'width')
  await page.keyboard.press('Meta+b')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(async () => (await workspace.boundingBox())!.width).toBe(initial)
  await page.getByLabel('搜索连接与对象').press('Meta+b')
  await expect(toggle).toBeFocused()
  await expect(page.locator('#connections')).toBeHidden()
})

test('连接树按分支收放，结果区从当前分隔位置收起并恢复', async ({ page }) => {
  await connectTestSession(page, () => [
    ['orders', 'BASE TABLE'],
    ['customers', 'BASE TABLE'],
  ])
  const tree = page.locator('.tree')
  const tables = tree.getByText('表', { exact: true })
  await expect(tree.getByText('orders')).toBeVisible()
  await expect(tree.locator('.fold-enter-active')).toHaveCount(0)
  await expectCollapse(tables, '[data-kind=group] + .fold', 'height')
  await expect(tree.getByText('orders')).toBeHidden()
  await tables.click()
  await expect(tree.getByText('customers')).toBeInViewport()
  await page.locator('.toolbar').getByText('新建查询').click()
  const bar = page.locator('.result-bar')
  const y = (await bar.boundingBox())!.y
  await expectCollapse(bar.getByText('收起结果'), '.result-content', 'height')
  await expect(page.locator('.result-content')).toHaveCount(0)
  await bar.getByText('展开结果').click()
  await expect.poll(async () => (await bar.boundingBox())!.y).toBe(y)
})

test('隐藏 CTE 时保留节点平滑移位，减少动态效果时立即切换', async ({ page }) => {
  await openLineage(page)
  const toggle = page.getByRole('button', { name: '隐藏 CTE', exact: true })
  const active = () =>
    page.locator('.card').evaluateAll((cards) => cards.some((el) => el.getAnimations().length > 0))
  await toggle.click()
  expect(await active()).toBe(true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(active).toBe(false)
  await page.getByRole('button', { name: '展开 CTE', exact: true }).click()
  await expect(page.getByRole('button', { name: 'sales', exact: true })).toBeVisible()
  expect(await active()).toBe(false)
  await page.getByTitle('收起 SQL 面板').click()
  await expect(page.getByLabel('分析设置')).toBeHidden()
  expect(await page.locator('.input-side').evaluate((el) => el.getAnimations().length)).toBe(0)
})
