import { quoted } from './connections'
import { parameterKind, requiresSize } from './columnTypes'
import type { Column, Kind, Table } from './types'

export type Structure = { columns: Column[]; comment?: string | null; view: boolean; mysqlDdl?: string }
export type Field = ReturnType<typeof fieldDraft>
export type NewIndex = { name: string; unique: boolean; fields: number[] }
export type StructureDraft = {
  nextId: number
  name: string
  comment: string
  fields: Field[]
  indexes: NewIndex[]
  removedIndexes: Set<string>
}

// PG time precision precedes the time zone qualifier.
export function splitType(ty: string) {
  const match = /^([a-z][a-z ]*)\((\d+(?:\s*,\s*-?\d+)?)\)( with(?:out)? time zone)?$/i.exec(ty)
  if (match) return { type: match[1] + (match[3] ?? ''), length: match[2] }
  const values = /^(enum|set)\((.+)\)$/i.exec(ty)
  return values ? { type: values[1], length: values[2] } : { type: ty, length: '' }
}

export function changeType(previous: Pick<Field, 'type' | 'length'>, value: string, pg: boolean) {
  const { type, length } = splitType(value.trim())
  if (length) return { type, length }
  const kind = parameterKind(type, pg)
  const keep =
    type.toLowerCase() === previous.type.toLowerCase() ||
    (kind && kind === parameterKind(previous.type, pg))
  return { type, length: (keep && previous.length) || (requiresSize(type, pg) ? '255' : '') }
}

// Only round-trip complete, ordinary SHOW CREATE column lines. An unrecognized
// clause (e.g. INVISIBLE or generated expressions) must never be lost to MODIFY.
function mysqlColumn(col: Column, line: string) {
  const prefix = '  ' + quoted('mysql', col.name) + ' ' + col.ty
  if (col.generated || !line.startsWith(prefix)) return col
  const tail = line.slice(prefix.length).replace(/,$/, '')
  const parts =
    /^((?: CHARACTER SET \w+)?(?: COLLATE \w+)?)( NOT NULL| NULL)?(?: DEFAULT (NULL|CURRENT_TIMESTAMP(?:\(\d+\))?|'(?:[^'\\]|\\.|'')*'))?( ON UPDATE CURRENT_TIMESTAMP(?:\(\d+\))?)?( COMMENT '(?:[^'\\]|\\.|'')*')?$/i.exec(
      tail,
    )
  if (!parts || (parts[2] === ' NOT NULL') !== (col.nullable === false)) return col
  return {
    ...col,
    default: parts[3] === 'NULL' ? null : parts[3],
    mysql: { charset: parts[1], onUpdate: parts[4] ?? '', comment: parts[5] ?? '' },
  }
}

type Original = Column & { mysql?: { charset: string; onUpdate: string; comment: string } }
export function fieldDraft(id: number, original?: Original) {
  return {
    id,
    original,
    name: original?.name ?? '',
    ...splitType(original?.ty ?? ''),
    notNull: original?.nullable === false || !!original?.pk,
    defaultValue: original?.default ?? '',
    comment: original?.comment ?? '',
    dropped: false,
  }
}

export function structureDraft(table: Table, source: Structure): StructureDraft {
  const ddl = source.mysqlDdl?.split('\n')
  return {
    nextId: source.columns.length,
    name: table.name,
    comment: source.comment ?? '',
    fields: source.columns.map((col, id) =>
      fieldDraft(id, ddl ? mysqlColumn(col, ddl[id + 1] ?? '') : col),
    ),
    indexes: [],
    removedIndexes: new Set(),
  }
}

function commentLiteral(kind: Kind, value: string) {
  if (!value && kind === 'postgres') return 'NULL'
  const prefix = kind === 'postgres' && value.includes('\\') ? 'E' : ''
  return prefix + "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "''") + "'"
}

export function fieldType(field: Field) {
  const size = field.length.trim()
  const type = field.type.trim()
  if (!size || type.includes('(')) return type
  return type.replace(/( with(?:out)? time zone)?$/i, (suffix) => '(' + size + ')' + suffix)
}

export function fieldChanged(f: Field) {
  const c = f.original
  return (
    !c ||
    f.dropped ||
    f.name !== c.name ||
    fieldType(f) !== c.ty ||
    f.notNull !== (c.nullable === false || !!c.pk) ||
    f.defaultValue !== (c.default ?? '') ||
    f.comment !== (c.comment ?? '')
  )
}

// Every statement targets the original table until the final rename. Index
// selections reference row identities, so column renames follow the draft.
export function structurePlan(
  kind: Kind,
  table: Table,
  source: Structure,
  draft: StructureDraft,
  indexNames: string[],
) {
  const pg = kind === 'postgres'
  const q = (name: string) => quoted(kind, name)
  const key = (name: string) => (pg ? name : name.toLowerCase())
  const path = q(table.schema) + '.' + q(table.name)
  const statements: string[] = []
  const alter = (action: string) => statements.push('ALTER TABLE ' + path + ' ' + action + ';')
  const invalid = (error: string) => ({ error, statements: [] as string[] })
  const fields = draft.fields.filter((f) => !f.dropped)
  const originalNames = new Set(fields.flatMap((f) => (f.original ? [key(f.original.name)] : [])))
  const names = new Set<string>()
  if (!draft.name.trim()) return invalid('请填写表名')
  if (!fields.length && draft.fields.length) return invalid('请至少保留一个字段')
  for (const f of fields) {
    if (!f.name.trim()) return invalid('请填写字段名')
    if (names.has(key(f.name))) return invalid('字段名重复 · ' + f.name)
    names.add(key(f.name))
    if (!f.type.trim()) return invalid('请填写字段类型 · ' + f.name)
    const size = f.length.trim()
    if (requiresSize(f.type, pg) && !size) return invalid('请填写字段长度 · ' + f.name)
    if (parameterKind(f.type, pg) === 'values') {
      if (
        fieldType(f) !== f.original?.ty &&
        !/^'(?:[^'\\]|\\.|'')*'(?:\s*,\s*'(?:[^'\\]|\\.|'')*')*$/.test(size)
      )
        return invalid("请填写可选值，如 'a','b' · " + f.name)
    } else if (size && !/^\d+(?:\s*,\s*-?\d+)?$/.test(size))
      return invalid('长度或精度应为数字，如 100 或 10,2 · ' + f.name)
    if (f.original && key(f.name) !== key(f.original.name) && originalNames.has(key(f.name)))
      return invalid('字段名仍被占用，请分步重命名 · ' + f.name)
    if (!fieldChanged(f)) continue
    const unsafe = /[;\0]|--|\/\*/
    if (
      (fieldType(f) !== f.original?.ty && unsafe.test(fieldType(f))) ||
      (f.defaultValue !== f.original?.default && unsafe.test(f.defaultValue))
    )
      return invalid('类型和默认值中不能包含语句分隔符或注释 · ' + f.name)
  }

  for (const name of draft.removedIndexes)
    statements.push('DROP INDEX ' + (pg ? q(table.schema) + '.' + q(name) : q(name) + ' ON ' + path) + ';')
  for (const f of draft.fields) if (f.dropped && f.original) alter('DROP COLUMN ' + q(f.original.name))
  for (const f of fields)
    if (f.original && f.name !== f.original.name)
      alter('RENAME COLUMN ' + q(f.original.name) + ' TO ' + q(f.name))

  for (const f of fields) {
    const col = q(f.name)
    const old = f.original
    const type = fieldType(f)
    const value = f.defaultValue.trim()
    if (!old) {
      alter(
        'ADD COLUMN ' +
          col +
          ' ' +
          type +
          (f.notNull ? ' NOT NULL' : '') +
          (value ? ' DEFAULT ' + value : '') +
          (!pg && f.comment ? ' COMMENT ' + commentLiteral(kind, f.comment) : ''),
      )
    } else if (
      !pg &&
      old.mysql &&
      (type !== old.ty || f.notNull !== !old.nullable || f.comment !== (old.comment ?? ''))
    ) {
      const { charset, onUpdate, comment } = old.mysql
      const note =
        f.comment === (old.comment ?? '') ? comment : ' COMMENT ' + commentLiteral(kind, f.comment)
      alter(
        'MODIFY COLUMN ' +
          col +
          ' ' +
          type +
          (/^(?:char|varchar|(?:tiny|medium|long)?text|enum|set)\b/i.test(type) ? charset : '') +
          (f.notNull ? ' NOT NULL' : ' NULL') +
          (value ? ' DEFAULT ' + value : '') +
          (/^(?:timestamp|datetime)\b/i.test(type) ? onUpdate : '') +
          note,
      )
    } else {
      const prefix = 'ALTER COLUMN ' + col + ' '
      if (pg && type !== old.ty) alter(prefix + 'TYPE ' + type)
      if (pg && f.notNull !== (old.nullable === false || !!old.pk))
        alter(prefix + (f.notNull ? 'SET' : 'DROP') + ' NOT NULL')
      if (f.defaultValue !== (old.default ?? ''))
        alter(prefix + (value ? 'SET DEFAULT ' + value : 'DROP DEFAULT'))
    }
    if (pg && f.comment !== (old?.comment ?? ''))
      statements.push(
        'COMMENT ON COLUMN ' + path + '.' + col + ' IS ' + commentLiteral(kind, f.comment) + ';',
      )
  }

  const indexes = new Set(indexNames.filter((name) => !draft.removedIndexes.has(name)).map(key))
  const byId = new Map(fields.map((f) => [f.id, f.name]))
  for (const index of draft.indexes) {
    if (!index.name.trim()) return invalid('请填写索引名')
    if (indexes.has(key(index.name))) return invalid('索引名重复 · ' + index.name)
    indexes.add(key(index.name))
    if (!index.fields.length || index.fields.some((id) => !byId.has(id)))
      return invalid('请为索引选择有效字段 · ' + index.name)
    if (new Set(index.fields).size !== index.fields.length) return invalid('索引字段重复 · ' + index.name)
    const columns = index.fields.map((id) => q(byId.get(id)!)).join(', ')
    statements.push(
      'CREATE ' +
        (index.unique ? 'UNIQUE ' : '') +
        'INDEX ' +
        q(index.name) +
        ' ON ' +
        path +
        ' (' +
        columns +
        ');',
    )
  }
  if (draft.comment !== (source.comment ?? '')) {
    const literal = commentLiteral(kind, draft.comment)
    if (pg) statements.push('COMMENT ON TABLE ' + path + ' IS ' + literal + ';')
    else alter('COMMENT = ' + literal)
  }
  if (draft.name !== table.name) alter('RENAME TO ' + q(draft.name))
  return { error: '', statements }
}
