import assert from 'node:assert/strict'
import test from 'node:test'

import { dueNightAuditDate } from '../features/keystone/lib/hotelBusinessTime'

const NY = 'America/New_York'
const day = (value: string) => new Date(`${value}T00:00:00.000Z`)

test('nothing is due while the business date is the property calendar date', () => {
  assert.equal(dueNightAuditDate(day('2026-11-05'), new Date('2026-11-05T20:00:00Z'), NY), null)
})

test('yesterday waits until 3am property time, then is due', () => {
  assert.equal(dueNightAuditDate(day('2026-11-05'), new Date('2026-11-06T06:30:00Z'), NY), null)
  assert.equal(dueNightAuditDate(day('2026-11-05'), new Date('2026-11-06T08:05:00Z'), NY)?.toISOString(), '2026-11-05T00:00:00.000Z')
})

test('a property several days behind catches up oldest first, at any hour', () => {
  assert.equal(dueNightAuditDate(day('2026-11-02'), new Date('2026-11-05T05:00:00Z'), NY)?.toISOString(), '2026-11-02T00:00:00.000Z')
})

test('uses the property zone, not UTC: Nov 6 00:30Z is still Nov 5 evening in New York', () => {
  assert.equal(dueNightAuditDate(day('2026-11-05'), new Date('2026-11-06T00:30:00Z'), NY), null)
})
