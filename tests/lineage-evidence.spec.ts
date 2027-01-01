import { test, expect } from '@playwright/test'
import { openLineage } from './lineage-input'

test('按关系查看依据、覆盖范围和未核实原因，导出保留缺口', async ({ page }) => {
  await openLineage(page, "SELECT amount, missing FROM orders WHERE status='paid'; SELECT * FROM ;")
  await page.getByRole('button', { name: /^诊断/ }).click()
  const coverage = page.getByLabel('依据与覆盖')
  await expect(coverage).toContainText('SQL 静态', { timeout: 2500 })
  await expect(coverage).toContainText('已解析 1 / 2')
  await expect(coverage).toContainText('未连接目录')
  const download = page.waitForEvent('download')
  await coverage.getByRole('button', { name: '导出依据' }).click()
  const rows = await (await download).createReadStream()
  let data = ''
  for await (const chunk of rows) data += chunk
  expect(data).toContain('orders.status')
  expect(data).toContain('解析失败')
  expect(data).toContain('WHERE')
})
test('已匹配字段和目录未匹配字段分别展示，不把目录比对当成运行证据', async ({ page }) => {
  await openLineage(page, 'SELECT amount, missing FROM orders', true)
  await page.getByRole('button', { name: '补充元数据', exact: true }).click()
  await page.getByRole('button', { name: '仅看静态' }).waitFor()
  await page.getByRole('button', { name: /^诊断/ }).click()
  const coverage = page.getByLabel('依据与覆盖')
  await expect(coverage).toContainText('目录匹配 1 / 1')
  await expect(coverage).toContainText('orders.missing')
  await expect(coverage).toContainText('目录未匹配')
  await expect(coverage).toContainText('SQL 静态 · 目录核对')
  await expect(coverage).not.toContainText('运行事件')
})
