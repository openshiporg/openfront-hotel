// node --import tsx --test features/storefront/lib/stay-calendar.test.ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { stayCalendar } from './stay-calendar';

const booking = {
  id: 'stay-1', confirmationNumber: 'C42', guestName: 'Guest', numberOfGuests: 2,
  checkInDate: '2026-03-07', checkOutDate: '2026-03-09',
};
const now = new Date('2026-01-02T03:04:05Z');
function calendar(line1: string, name = 'Hotel', guestName = booking.guestName) {
  return stayCalendar({ ...booking, guestName }, { name, address: { line1, line2: '' } }, now);
}
const unfold = (ics: string) => ics.replace(/\r\n /g, '');

test('75 octets fit, the 76th starts a continuation with its own space', () => {
  const prefix = 'x'.repeat(66); // LOCATION: is nine octets
  assert.ok(calendar(prefix).includes(`LOCATION:${prefix}\r\nSTATUS:`));
  assert.ok(calendar(prefix + 'y').includes(`LOCATION:${prefix}\r\n y\r\nSTATUS:`));
});

test('multilingual fields round-trip through the browser download without splitting a character', async () => {
  const name = '旅館🌿'.repeat(18);
  const guest = 'Éva 🌍'.repeat(30);
  const address = 'a'.repeat(65) + '🌍東京'.repeat(32);
  const ics = await new Blob([calendar(address, name, guest)], { type: 'text/calendar' }).text();
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  const lines = unfold(ics).split('\r\n');
  assert.ok(lines.includes(`SUMMARY:${name} stay - C42`));
  assert.ok(lines.includes(`LOCATION:${address}`));
  assert.ok(lines.includes(`DESCRIPTION:Reservation for ${guest}. Confirmation: C42. Guests: 2. Check arrival hours with the property.`));
});

test('CR, LF and CRLF become text line breaks while punctuation stays escaped', () => {
  const result = unfold(calendar('A\rB\nC\r\nD;E,F\\G'));
  assert.ok(result.includes('LOCATION:A\\nB\\nC\\nD\\;E\\,F\\\\G\r\n'));
  assert.doesNotMatch(result.replaceAll('\r\n', ''), /[\r\n]/);
});

test('preserves UID, UTC stamp and exclusive checkout over a DST weekend', () => {
  const ics = unfold(calendar('Road'));
  assert.ok(ics.includes('UID:hotel-booking-stay-1\r\nDTSTAMP:20260102T030405Z\r\nDTSTART;VALUE=DATE:20260307\r\nDTEND;VALUE=DATE:20260309\r\n'));
  assert.ok(ics.endsWith('STATUS:CONFIRMED\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'));
});
