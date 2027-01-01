import { cardWidth, notation, rowHeight, type route } from './layout'
import { qualified } from './model'

function xml(value: string) {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
function label(value: string, limit: number) {
  const chars = Array.from(value)
  let length = 0
  for (const [i, c] of chars.entries()) {
    length += c.charCodeAt(0) > 255 ? 2 : 1
    if (length > limit) return xml(chars.slice(0, i - 1).join('') + '…')
  }
  return xml(value)
}

// Keep the current layout and visibility, independent of the viewport and theme.
// Only geometry and escaped text go into the standalone file.
export function exportSvg(graph: ReturnType<typeof route>, qualify: boolean) {
  const { x, y, width, height } = graph
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" font-family="Menlo,Consolas,monospace" font-size="12" fill="#202638"><rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#f8f9fc"/>`,
  ]
  for (const w of graph.wires) {
    const r = w.relation
    const title = [
      r.virtual ? '虚拟关系' : '外键',
      r.name,
      qualified(r.from),
      r.source,
      '→',
      qualified(r.to),
      r.target,
      r.pairs.map(([a, b]) => a + ' → ' + b).join(', '),
    ].join(' ')
    svg.push(
      `<g fill="none" stroke="${r.virtual ? '#9452c4' : '#526e99'}" stroke-width="1.6"><title>${xml(title)}</title><path d="${w.d}" ${r.virtual ? 'stroke-dasharray="6 5"' : ''}/>`,
    )
    for (const p of [w.start, w.end]) {
      svg.push(
        `<g transform="translate(${p.x} ${p.y}) scale(${p.direction} 1)"><path d="${notation(p.cardinality)}"/>`,
      )
      if (p.cardinality.startsWith('0')) svg.push('<circle cx="17" cy="0" r="4" fill="#f8f9fc"/>')
      svg.push('</g>')
    }
    svg.push('</g>')
  }
  for (const c of graph.cards) {
    const t = c.table
    svg.push(
      `<g transform="translate(${c.x} ${c.y})"><title>${xml(qualified(t))}</title><rect width="${cardWidth}" height="${c.height}" rx="9" fill="white" stroke="#a8b9d3"/><rect width="${cardWidth}" height="${c.header}" rx="9" fill="#eaf1ff"/><text x="12" y="24" font-weight="bold">${label(qualify ? qualified(t) : t.name, 29)}</text>`,
    )
    if (c.note)
      svg.push(
        `<text x="12" y="43" font-size="11" fill="#52617a"><title>${xml(c.note)}</title>${label(c.note, 31)}</text>`,
      )
    c.rows.forEach((f, i) => {
      const y = c.header + rowHeight * (i + 0.5) + 4
      const flags = [f.pk ? 'P' : f.unique ? 'U' : '', f.fk ? 'F' : f.virtual ? 'V' : ''].join('')
      const description = [f.name, f.type, f.nullable ? 'NULL' : 'NOT NULL', f.comment].join(' ')
      svg.push(
        `<g><title>${xml(description)}</title><text x="9" y="${y}" fill="#285db9">${flags}</text><text x="31" y="${y}">${label(f.name, 15)}</text><text x="219" y="${y}" text-anchor="end" fill="#52617a" font-size="11">${label(f.type, 11)}</text><circle cx="229" cy="${y - 4}" r="2.5" stroke="#68738b" fill="${f.nullable ? 'white' : '#68738b'}"/></g>`,
      )
    })
    svg.push('</g>')
  }
  return svg.join('') + '</svg>'
}
