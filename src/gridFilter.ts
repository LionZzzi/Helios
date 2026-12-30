export const operators = {
  contains: '包含',
  notContains: '不包含',
  startsWith: '开头是',
  endsWith: '结尾是',
  eq: '等于',
  ne: '不等于',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  null: '为 NULL',
  notNull: '不为 NULL',
}

export type Condition = { column: string; op: keyof typeof operators; value: string }
export type Filter = { logic: 'AND' | 'OR'; conditions: Condition[] }

const symbols: Partial<Record<Condition['op'], string>> = {
  eq: '=',
  ne: '<>',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
}

export function needsValue(op: Condition['op']) {
  return op !== 'null' && op !== 'notNull'
}

export function describeFilter(filter: Filter) {
  return filter.conditions
    .map(({ column, op, value }) => {
      if (!needsValue(op)) return column + (op === 'null' ? ' IS NULL' : ' IS NOT NULL')
      const label = symbols[op] ?? operators[op]
      return [column, label, value || "''"].join(' ')
    })
    .join(' ' + filter.logic + ' ')
}
