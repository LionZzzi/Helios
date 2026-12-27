import { HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'

export const sqlTheme = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: 'var(--sql-keyword)' },
  { tag: [tags.comment], color: 'var(--sql-comment)' },
  { tag: [tags.literal, tags.string], color: 'var(--sql-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--sql-number)' },
  { tag: [tags.typeName, tags.standard(tags.name)], color: 'var(--sql-type)' },
  { tag: [tags.name, tags.variableName, tags.propertyName], color: 'var(--sql-name)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--fg)' },
])
