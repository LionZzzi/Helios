import type { Completion } from '@codemirror/autocomplete'
export const maxResults = 200

// Match the field itself even when the inserted label includes an alias.
// Prefer prefix matches to partial matches and comments.
export function candidates(prefix: string) {
  const needle = prefix.toLowerCase()
  const ranked = new Map<string, { item: Completion; score: number }>()
  function add(item: Completion, priority: number, name = item.label, note?: string) {
    let score = priority
    if (needle) {
      const value = name.toLowerCase()
      if (value === needle) score += 60
      else if (value.startsWith(needle)) score += 45
      else if (value.includes(needle)) score += 20
      else if (note?.toLowerCase().includes(needle)) score += 15
      else {
        if (needle.length < 2) return
        let start = 0
        for (const ch of needle) {
          const index = value.indexOf(ch, start)
          if (index < 0) return
          start = index + 1
        }
      }
    }
    const prior = ranked.get(item.label)
    if (!prior || score > prior.score) ranked.set(item.label, { item, score })
  }
  function result() {
    return [...ranked.values()]
      .sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
      .slice(0, maxResults)
      .map((r) => r.item)
  }
  function getMatch(item: Completion) {
    const i = item.label.toLowerCase().indexOf(needle)
    return i < 0 || !needle ? [] : [i, i + needle.length]
  }
  return { add, result, getMatch }
}
