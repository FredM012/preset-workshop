import { expect, test } from 'bun:test'
import { changedRegion } from '../src/quick-tools'

test('changedRegion keeps only the edited lines', () => {
  expect(changedRegion('a\nb\nc', 'a\nB\nc')).toEqual({ before: 'b', after: 'B' })
  expect(changedRegion('a\na', 'a')).toEqual({ before: 'a', after: '' })
})
