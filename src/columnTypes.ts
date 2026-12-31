function group(label: string, ...names: string[]) {
  return names.map((name) => ({ name, label }))
}

const common = [
  { name: 'bigint', label: '大整数' },
  { name: 'varchar', label: '变长字符串' },
  { name: 'text', label: '文本' },
]
const mysql = [
  { name: 'int', label: '整数' },
  ...common,
  { name: 'decimal', label: '定点数' },
  { name: 'datetime', label: '日期时间' },
  { name: 'timestamp', label: '时间戳' },
  { name: 'json', label: 'JSON 文档' },
  ...group(
    '数值',
    'tinyint',
    'smallint',
    'mediumint',
    'integer',
    'numeric',
    'float',
    'double',
    'bit',
    'boolean',
  ),
  ...group(
    '无符号',
    'tinyint unsigned',
    'smallint unsigned',
    'mediumint unsigned',
    'int unsigned',
    'bigint unsigned',
  ),
  ...group('字符', 'char', 'tinytext', 'mediumtext', 'longtext'),
  { name: 'enum', label: '枚举' },
  { name: 'set', label: '集合' },
  ...group('日期时间', 'date', 'time', 'year'),
  ...group('二进制', 'binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob'),
  ...group(
    '空间',
    'geometry',
    'point',
    'linestring',
    'polygon',
    'multipoint',
    'multilinestring',
    'multipolygon',
    'geometrycollection',
  ),
]
const postgres = [
  { name: 'integer', label: '整数' },
  ...common,
  { name: 'numeric', label: '精确数值' },
  { name: 'boolean', label: '布尔值' },
  { name: 'timestamp', label: '无时区时间戳' },
  { name: 'timestamptz', label: '带时区时间戳' },
  { name: 'uuid', label: '唯一标识符' },
  { name: 'jsonb', label: '二进制 JSON' },
  ...group('数值', 'smallint', 'int', 'decimal', 'real', 'double precision', 'money'),
  ...group('字符', 'char', 'character', 'character varying'),
  ...group(
    '日期时间',
    'date',
    'time',
    'timetz',
    'time with time zone',
    'time without time zone',
    'timestamp with time zone',
    'timestamp without time zone',
    'interval',
  ),
  ...group('二进制', 'bytea', 'bit', 'bit varying', 'varbit'),
  ...group('文档', 'json', 'xml', 'tsvector', 'tsquery'),
  ...group('网络', 'inet', 'cidr', 'macaddr', 'macaddr8'),
  ...group('数组', 'integer[]', 'bigint[]', 'text[]', 'uuid[]', 'jsonb[]'),
  ...group('范围', 'int4range', 'int8range', 'numrange', 'daterange', 'tsrange', 'tstzrange'),
  ...group('几何', 'point', 'line', 'lseg', 'box', 'path', 'polygon', 'circle'),
]
// Serial types expand to a sequence and a default at column creation.
const postgresNew = [...postgres, ...group('自增', 'serial', 'bigserial', 'smallserial')]
export function typeOptions(pg: boolean, adding: boolean) {
  return pg ? (adding ? postgresNew : postgres) : mysql
}

export function parameterKind(type: string, pg: boolean) {
  const name = type.trim().toLowerCase()
  if (/^(char|varchar|character|character varying)$/.test(name)) return 'characters'
  if (/^(numeric|decimal)$/.test(name)) return 'precision'
  if (/^(time|timestamp)( with(out)? time zone)?$/.test(name)) return 'time'
  if (/^(bit|bit varying|varbit)$/.test(name)) return 'bits'
  if (pg && /^(timestamptz|timetz|interval)$/.test(name)) return 'time'
  if (!pg && name === 'datetime') return 'time'
  if (!pg && /^(binary|varbinary)$/.test(name)) return 'bytes'
  if (!pg && /^(enum|set)$/.test(name)) return 'values'
}

export function requiresSize(type: string, pg: boolean) {
  return !pg && /^(varchar|varbinary)$/i.test(type.trim())
}
