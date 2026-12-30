// One private identity for the two local Helios builds. No change to system trust
// or the default login keychain. The signing password never goes into argv.
import { spawnSync } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const root = join(homedir(), 'Library', 'Application Support', 'Helios', 'development-signing')
const identifier = 'app.helios.database'

function command(bin, args, options = {}) {
  const result = spawnSync('/usr/bin/' + bin, args, { encoding: 'utf8', ...options })
  if (result.status !== 0) {
    // Do not propagate arguments, input, or an OpenSSL environment in exceptions.
    throw new Error(
      `Helios 本机签名失败 (${bin} ${args[0]}, ${result.status})。` +
        (bin === 'codesign' ? result.stderr.trim() : '请检查开发签名钥匙串和证书。'),
    )
  }
  return result.stdout
}

// Pass a single command to security's stdin. Reject syntax that would allow a
// path to introduce a second command, and never print the command on failure.
function security(action, ...args) {
  const input = args.map((value) => {
    if (/["\\\r\n]/.test(value)) throw new Error('签名目录路径包含不支持的字符')
    return '"' + value + '"'
  })
  command('security', ['-i'], { input: [action, ...input].join(' ') + '\n' })
}

function privatePath(file, directory = false) {
  const stat = lstatSync(file)
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o077) !== 0
  ) {
    throw new Error(`开发签名目录和文件应仅当前用户可读写。请检查 ${file}`)
  }
}

function initialize(dir, keychain, cert, config) {
  // Exclusive creation. Never rotate an existing or incomplete identity.
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 })
  mkdirSync(dir, { mode: 0o700 })
  const tmp = mkdtempSync(join(dir, 'setup-'))
  const password = randomBytes(32).toString('hex')
  const key = join(tmp, 'private.pem')
  const bundle = join(tmp, 'identity.p12')
  const settings = join(tmp, 'openssl.cnf')
  try {
    writeFileSync(
      settings,
      `[req]
distinguished_name=subject
prompt=no
x509_extensions=extensions
[subject]
CN=Helios Local Development
[extensions]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
`,
    )
    command('openssl', [
      'req',
      '-newkey',
      'rsa:3072',
      '-x509',
      '-sha256',
      '-days',
      '3650',
      '-nodes',
      '-config',
      settings,
      '-keyout',
      key,
      '-out',
      cert,
    ])
    chmodSync(cert, 0o600)
    command(
      'openssl',
      ['pkcs12', '-export', '-inkey', key, '-in', cert, '-out', bundle, '-passout', 'stdin'],
      { input: password + '\n' },
    )
    security('create-keychain', '-p', password, keychain)
    chmodSync(keychain, 0o600)
    security('set-keychain-settings', '-lut', '21600', keychain)
    security('unlock-keychain', '-p', password, keychain)
    security('import', bundle, '-k', keychain, '-P', password, '-T', '/usr/bin/codesign')
    security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain)
    const fingerprint = new X509Certificate(readFileSync(cert)).fingerprint
    writeFileSync(config, JSON.stringify({ fingerprint, password }), { flag: 'wx', mode: 0o600 })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

export function signLocal(target, dir = root) {
  const keychain = join(dir, 'development.keychain-db')
  const cert = join(dir, 'development.pem')
  const config = join(dir, 'identity.json')
  if (!existsSync(dir)) initialize(dir, keychain, cert, config)
  privatePath(dir, true)
  for (const file of [keychain, cert, config]) privatePath(file)
  const certificate = new X509Certificate(readFileSync(cert))
  let credentials
  try {
    credentials = JSON.parse(readFileSync(config, 'utf8'))
  } catch {
    throw new Error('开发签名配置损坏，请恢复原配置。')
  }
  if (
    credentials?.fingerprint !== certificate.fingerprint ||
    !/^[a-f0-9]{64}$/.test(credentials.password) ||
    Date.parse(certificate.validTo) <= Date.now()
  ) {
    throw new Error('开发签名身份不匹配或已过期，已保留原文件。')
  }
  security('unlock-keychain', '-p', credentials.password, keychain)
  const identity = certificate.fingerprint.replaceAll(':', '')
  const requirement = `identifier "${identifier}" and certificate leaf = H"${identity}"`
  const args = [
    '--force',
    '--sign',
    identity,
    '--keychain',
    realpathSync(keychain),
    '--identifier',
    identifier,
    '--requirements',
    '=designated => ' + requirement,
    '--timestamp=none',
  ]
  if (!target.endsWith('.app')) args.push('--preserve-metadata=entitlements')
  command('codesign', [...args, target])
  command('codesign', ['--verify', '--strict', '-R', '=' + requirement, target])
}
