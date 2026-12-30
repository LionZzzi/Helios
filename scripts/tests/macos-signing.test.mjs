import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { signLocal } from '../macos-signing.mjs'

test(
  'rebuilt Helios can reopen a private test item without interaction',
  {
    skip: process.platform !== 'darwin',
  },
  () => {
    const tmp = mkdtempSync(join(tmpdir(), 'helios sign test-'))
    const dir = join(tmp, 'identity')
    const keychain = join(tmp, 'data.keychain-db')
    const binary = join(tmp, 'helios')
    const source = join(import.meta.dirname, 'keychain-fixture.c')
    const build = (flag) => {
      execFileSync('/usr/bin/clang', [
        source,
        '-o',
        binary,
        flag,
        '-Wno-deprecated-declarations',
        '-framework',
        'Security',
        '-framework',
        'CoreFoundation',
      ])
    }
    const run = (action) => spawnSync(binary, [action, keychain], { timeout: 8000 }).status
    const signature = () => {
      const result = spawnSync('/usr/bin/codesign', ['-d', '-vvv', '-r-', binary], { encoding: 'utf8' })
      assert.equal(result.status, 0)
      return result.stdout + result.stderr
    }
    try {
      build('-O0')
      signLocal(binary, dir)
      const first = signature()
      assert.equal(run('create'), 0)
      build('-O2')
      execFileSync(
        '/usr/bin/codesign',
        ['--force', '--sign', '-', '--identifier', 'app.helios.database', binary],
        { stdio: 'pipe' },
      )
      assert.equal(run('read'), 6, 'independent ad-hoc build must not be trusted')
      signLocal(binary, dir)
      const second = signature()
      assert.notEqual(first.match(/CDHash=(\w+)/)[1], second.match(/CDHash=(\w+)/)[1])
      assert.equal(first.match(/designated => (.*)/)[1], second.match(/designated => (.*)/)[1])
      assert.equal(run('read'), 0, 'stable signing must keep access after recompilation')
    } finally {
      for (const file of [keychain, join(dir, 'development.keychain-db')]) {
        if (existsSync(file)) execFileSync('/usr/bin/security', ['delete-keychain', file])
      }
      rmSync(tmp, { recursive: true, force: true })
    }
  },
)
