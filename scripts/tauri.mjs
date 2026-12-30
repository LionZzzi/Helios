import cli from '@tauri-apps/cli'

const args = process.argv.slice(2)
if (process.platform === 'darwin' && args[0] === 'dev') {
  // Tauri starts cargo run from src-tauri on each native rebuild.
  for (const arch of ['AARCH64', 'X86_64']) {
    const name = 'CARGO_TARGET_' + arch + '_APPLE_DARWIN_RUNNER'
    if (process.env[name]) throw new Error(`请先取消自定义的 ${name}，以便 Helios 使用本机开发签名。`)
    process.env[name] = 'node ../scripts/run-macos.mjs'
  }
}
await cli.run(args, 'tauri')
