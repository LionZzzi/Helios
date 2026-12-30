import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { signLocal } from './macos-signing.mjs'

const [binary, ...args] = process.argv.slice(2)
const target = realpathSync(binary)
const cargoTarget = realpathSync(process.env.CARGO_TARGET_DIR || 'target')
const profile = dirname(target)
const build = dirname(profile)
const allowed = ['', 'aarch64-apple-darwin', 'x86_64-apple-darwin'].map((arch) =>
  resolve(cargoTarget, arch),
)
if (
  !lstatSync(binary).isFile() ||
  basename(target) !== 'helios' ||
  !['debug', 'release'].includes(basename(profile)) ||
  !allowed.includes(build)
) {
  throw new Error('本机签名仅适用于 Helios 的 Cargo 构建。')
}
signLocal(target)
process.execve(target, [target, ...args], process.env)
