import type { Table } from '../types'

const tableType = 'application/x-helios-table'

export function dragTable(event: DragEvent, id: string, db: string, table: Table) {
  const data = event.dataTransfer
  if (!data) return
  data.effectAllowed = 'copy'
  data.setData(tableType, JSON.stringify({ id, db, ...table }))
}

export function hasTable(event: DragEvent) {
  return event.dataTransfer?.types.includes(tableType)
}

export function droppedTable(event: DragEvent, id: string, db: string): Table | undefined {
  try {
    const data = JSON.parse(event.dataTransfer!.getData(tableType))
    if (
      data.id === id &&
      data.db === db &&
      typeof data.schema === 'string' &&
      typeof data.name === 'string'
    )
      return { schema: data.schema, name: data.name }
  } catch {
    // Only accept a complete reference to a table in the current diagram.
  }
}
