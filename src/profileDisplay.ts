import type { Profile } from './types'

function maskedHost(host: string) {
  const octets = host.split('.')
  if (octets.length === 4 && octets.every((segment) => /^\d{1,3}$/.test(segment))) {
    return octets[0] + '.***.***.' + octets[3]
  }
  if (host.includes(':')) return '[****]'
  return host.slice(0, Math.min(3, Math.floor(host.length / 2))) + '***'
}

export function displayName(p: Profile) {
  // A generated profile name may itself be host:port.
  return p.name
    .replaceAll(p.host + ':' + p.port, maskedHost(p.host) + ':****')
    .replaceAll(p.host, maskedHost(p.host))
}
export function subtitle(p: Profile) {
  return (p.kind === 'mysql' ? 'MySQL' : 'PostgreSQL') + ' · ' + maskedHost(p.host) + ':****'
}
