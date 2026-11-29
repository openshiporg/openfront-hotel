import assert from 'node:assert/strict'
import test from 'node:test'

import { dueNightAuditDate, earliestSellableArrivalDate } from '../features/keystone/lib/hotelBusinessTime'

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

test('after midnight, before the day closes, tonight can still be sold', () => {
  // 00:30 New York on Nov 29; business date still Nov 28.
  assert.equal(earliestSellableArrivalDate(new Date('2026-11-29T05:30:00Z'), NY, day('2026-11-28')).toISOString().slice(0, 10), '2026-11-28')
})

test('the calendar date is the floor once the business date has caught up or is stale', () => {
  assert.equal(earliestSellableArrivalDate(new Date('2026-11-29T15:00:00Z'), NY, day('2026-11-29')).toISOString().slice(0, 10), '2026-11-29')
  assert.equal(earliestSellableArrivalDate(new Date('2026-11-29T15:00:00Z'), NY, day('2026-11-21')).toISOString().slice(0, 10), '2026-11-29')
  assert.equal(earliestSellableArrivalDate(new Date('2026-11-29T15:00:00Z'), NY, null).toISOString().slice(0, 10), '2026-11-29')
})
