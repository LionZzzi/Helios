import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, globSync, mkdirSync, readFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'

const native = process.platform === 'win32'
const target = native ? 'x86_64-pc-windows-msvc' : 'x86_64-pc-windows-gnullvm'
const env = process.env
env.CARGO_TARGET_DIR = resolve(env.CARGO_TARGET_DIR || 'src-tauri/target')
const release = join(env.CARGO_TARGET_DIR, target, 'release')

function tauri(command, ...args) {
  execFileSync(process.execPath, ['scripts/tauri.mjs', command, '--target', target, ...args], {
    stdio: 'inherit',
  })
}

if (native) {
  tauri('build')
} else {
  // Use the project-local tools when present, or a normal LLVM-MinGW and NSIS on PATH.
  const tools = []
  if (existsSync('.tools/cargo/bin/rustup') && existsSync('.tools/rustup')) {
    env.RUSTUP_HOME ??= resolve('.tools/rustup')
    env.CARGO_HOME ??= resolve('.tools/cargo')
    tools.push(join(env.CARGO_HOME, 'bin'))
  }
  const llvm = globSync('.tools/llvm-mingw-*/bin').sort().at(-1)
  const nsis = globSync('.tools/makensis/*/bin').sort().at(-1)
  if (llvm) tools.push(resolve(llvm))
  if (nsis) {
    tools.push(resolve(nsis))
    env.NSISDIR ??= resolve(nsis, '../share/nsis')
  }
  env.PATH = [...tools, env.PATH].join(delimiter)
  env.CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER ??= 'x86_64-w64-mingw32-clang'
  env.CC_x86_64_pc_windows_gnullvm ??= 'x86_64-w64-mingw32-clang'
  env.AR_x86_64_pc_windows_gnullvm ??= 'llvm-ar'

  // MSVC links the loader statically. GNU builds put a DLL beside the executable.
  tauri('build', '--no-bundle')
  const loader = join(release, 'WebView2Loader.dll')
  const config = { bundle: { resources: { [loader]: 'WebView2Loader.dll' } } }
  tauri('bundle', '--config', JSON.stringify(config))
}

const { productName, version } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'))
const installer = `${productName}_${version}_x64-setup.exe`
mkdirSync('dist-desktop', { recursive: true })
copyFileSync(join(release, 'bundle/nsis', installer), join('dist-desktop', installer))
console.log(`Created dist-desktop/${installer}`)
