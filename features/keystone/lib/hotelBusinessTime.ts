import { HOTEL_PROPERTY_KEY } from './hotelLifecycle';

export const HOTEL_BUSINESS_DATE_LOCK = `hotel-business-date:${HOTEL_PROPERTY_KEY}`;

export async function lockHotelBusinessDate(prisma: any) {
  await prisma.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', HOTEL_BUSINESS_DATE_LOCK);
}

export function validatePropertyTimeZone(value: unknown) {
  const zone = String(value || '').trim();
  if (!zone || zone.length > 100) throw new Error('A property IANA time zone is required.');
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(); }
  catch { throw new Error('Property time zone is invalid.'); }
  return zone;
}

function parts(instant: Date, timeZone: string) {
  const fields = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(instant);
  return Object.fromEntries(fields.map(field => [field.type, field.value]));
}

/** Room nights/business dates are calendar labels, represented as UTC midnight, never local instants. */
export function propertyCalendarDate(now: Date, timeZone: string) {
  const p = parts(now, validatePropertyTimeZone(timeZone));
  return new Date(`${p.year}-${p.month}-${p.day}T00:00:00.000Z`);
}

/**
 * The earliest arrival date that can still be sold. Normally the property calendar date; in the hours after
 * midnight before the night audit closes the day, it is the still-open business date (a late walk-in books "tonight").
 * A business date more than one day behind the calendar is ignored.
 */
export function earliestSellableArrivalDate(now: Date, timeZone: string, currentBusinessDate?: Date | string | null) {
  const calendar = propertyCalendarDate(now, timeZone);
  if (!currentBusinessDate) return calendar;
  const business = new Date(currentBusinessDate); business.setUTCHours(0, 0, 0, 0);
  if (Number.isNaN(business.getTime())) return calendar;
  return calendar.getTime() - business.getTime() === 86_400_000 ? business : calendar;
}

/** True when a scheduled service date has already fallen behind the property's local calendar date. */
export function isPastPropertyCalendarDate(serviceDate: string | Date, now: Date, timeZone: string) {
  const scheduled = new Date(serviceDate);
  if (Number.isNaN(scheduled.getTime())) throw new Error('Service date is invalid.');
  scheduled.setUTCHours(0, 0, 0, 0);
  return scheduled.getTime() < propertyCalendarDate(now, timeZone).getTime();
}

/** Property-local hour after which yesterday's business date closes without a staff click (like a PMS auto-audit). */
export const AUTO_NIGHT_AUDIT_LOCAL_HOUR = 3;

/**
 * The business date that is due to close now, or null. A date is due once the property's local
 * calendar has moved past it and the local clock has reached the audit hour on the following day.
 * Any later day counts, so a property that fell behind catches up oldest date first.
 */
export function dueNightAuditDate(currentBusinessDate: Date, now: Date, timeZone: string, auditHour = AUTO_NIGHT_AUDIT_LOCAL_HOUR) {
  const today = propertyCalendarDate(now, timeZone);
  const current = new Date(currentBusinessDate);
  current.setUTCHours(0, 0, 0, 0);
  if (current.getTime() >= today.getTime()) return null;
  const nextDay = new Date(current);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  if (nextDay.getTime() === today.getTime() && Number(parts(now, timeZone).hour) < auditHour) return null;
  return current;
}

function businessDayKey(value: string | Date) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Business date is invalid.');
  return date.toISOString().slice(0, 10);
}

export function assertCheckInOnOpenBusinessDate(arrivalDate: string | Date, currentBusinessDate: string | Date) {
  const arrivalDay = businessDayKey(arrivalDate);
  const businessDay = businessDayKey(currentBusinessDate);
  if (arrivalDay > businessDay) {
    throw new Error(`The business date is still ${businessDay}. Run the night audit to close it before checking in arrivals for ${arrivalDay}.`);
  }
  if (arrivalDay !== businessDay) {
    throw new Error(`Check-in is only allowed on the reservation arrival business date ${arrivalDay}; current business date is ${businessDay}.`);
  }
}

/**
 * Check-out is due on the departure business date. A guest may also leave early on the
 * day of their last booked night (including an arrival-day departure): that night stays
 * charged, as the room was occupied. Further unused nights are removed first through the
 * in-house stay change, with its waiver reason and approval rules. Returns true for an early departure.
 */
export function assertCheckoutDateReached(checkOutDate: string | Date, currentBusinessDate: string | Date) {
  const departureDay = businessDayKey(checkOutDate);
  const businessDay = businessDayKey(currentBusinessDate);
  const lastNightDeparture = businessDayKey(new Date(new Date(currentBusinessDate).getTime() + 86_400_000));
  if (departureDay > lastNightDeparture) {
    throw new Error(`This guest is booked to depart on ${departureDay}. To check out early, first set New departure to ${lastNightDeparture} under Departure date and choose Reprice remaining stay (tonight stays charged; removing later nights needs a waiver reason), then check out.`);
  }
  return departureDay > businessDay;
}

/** Resolve arrival policy once at booking. Reject nonexistent local times; repeated times use the earlier instant. */
export function propertyArrivalInstant(day: string | Date, time: string, zone: string) {
  const date = new Date(day).toISOString().slice(0, 10);
  const match = String(time).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) throw new Error('Property arrival time is invalid.');
  let hour = Number(match[1]); const minute = Number(match[2]);
  if (minute > 59 || (match[3] ? hour < 1 || hour > 12 : hour > 23)) throw new Error('Property arrival time is invalid.');
  if (match[3]) hour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
  const timeZone = validatePropertyTimeZone(zone);
  const wall = Date.parse(`${date}T${String(hour).padStart(2, '0')}:${match[2]}:00.000Z`);
  const offsets = new Set<number>();
  for (const delta of [-86_400_000, 0, 86_400_000]) {
    const sample = new Date(wall + delta); const p = parts(sample, timeZone);
    offsets.add(Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.000Z`) - sample.getTime());
  }
  const candidates = [...offsets].map(offset => new Date(wall - offset)).filter(candidate => {
    const p = parts(candidate, timeZone);
    return `${p.year}-${p.month}-${p.day}` === date && Number(p.hour) === hour && Number(p.minute) === minute;
  }).sort((a, b) => a.getTime() - b.getTime());
  if (!candidates.length) throw new Error('Arrival time does not exist on this date in the property time zone.');
  return candidates[0];
}

export async function currentPostingDate(prisma: any, requested?: string | Date | null) {
  await lockHotelBusinessDate(prisma);
  const clock = await prisma.hotelBusinessDate.findUnique({ where: { id: 1 } });
  if (!clock) throw new Error('Property business date is not configured.');
  const current = new Date(clock.currentBusinessDate);
  const day = requested ? new Date(requested) : current;
  if (Number.isNaN(day.getTime())) throw new Error('serviceDate must be a valid date.');
  day.setUTCHours(0, 0, 0, 0);
  if (day.getTime() !== current.getTime()) throw new Error('Post to the current business date; prior-period corrections require a current-day reasoned reversal.');
  return day;
}
