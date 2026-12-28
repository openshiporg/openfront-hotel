'use client';

import React from 'react';
import { useSearchParams } from 'next/navigation';

import { CalendarDays, MousePointerClick } from 'lucide-react';
import { ReservationCalendar } from '@/features/platform/reservations/components/ReservationCalendar';
import { toast } from 'sonner';
import { StaffReservationForm } from '@/features/platform/reservations/components/StaffReservationForm';
import { MetaItem, PlatformPage } from '@/features/platform/components/PlatformPage';
import { WorkspaceError } from '@/features/platform/components/WorkspaceControls';
import {
  amendReservationStayAction,
  cancelReservationAction,
  getReservationCalendarWorkspace,
  updateReservationStatusAction,
} from '../actions';
import { timeZoneLabel } from '@/features/platform/lib/format';

type ReservationStatus =
  | 'pending'
  | 'confirmed'
  | 'checked_in'
  | 'checked_out'
  | 'cancelled'
  | 'cancellation_pending'
  | 'no_show';

interface ReservationCalendarItem {
  id: string;
  confirmationNumber: string;
  guestName: string;
  checkInDate: string;
  checkOutDate: string;
  status: ReservationStatus;
  source: string;
  numberOfGuests: number;
  totalAmount: number;
  balanceDue: number;
  roomId: string | null;
  roomNumber: string | null;
  roomTypeId: string | null;
  roomTypeName: string | null;
}

interface ReservationCalendarRoom {
  id: string;
  roomNumber: string;
  status: string;
  roomType?: { id: string; name: string } | null;
}

interface ReservationCalendarResponse {
  hotelReservationCalendar: {
    businessDate?: string;
    timeZone?: string | null;
    reservations: Array<{
    id: string;
    confirmationNumber: string;
    guestName: string;
    checkInDate: string;
    checkOutDate: string;
    status: string;
    source: string;
    numberOfGuests: number;
    totalAmount: number;
    balanceDue: number;
    room?: { id: string; roomNumber: string } | null;
    roomType?: { id: string; name: string } | null;
  }>;
    rooms: ReservationCalendarRoom[];
  };
}

function initialCalendarRange() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start, end: new Date(start.getTime() + 14 * 86_400_000) };
}

/** A real calendar day from the address, or null. */
function linkedDay(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

// An answer can arrive while another guest's details are open, so every message names its reservation.
function about(reservations: Array<{ id: string; guestName: string; confirmationNumber: string }>, bookingId: string) {
  const item = reservations.find(entry => entry.id === bookingId);
  return item ? `${item.guestName} · ${item.confirmationNumber}` : 'Reservation';
}

export function ReservationsPage() {
  const searchParams = useSearchParams();
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [reservations, setReservations] = React.useState<ReservationCalendarItem[]>([]);
  const [rooms, setRooms] = React.useState<ReservationCalendarRoom[]>([]);
  const [businessDate, setBusinessDate] = React.useState<string | null>(null);
  const [timeZone, setTimeZone] = React.useState<string | null>(null);
  const [loadedStart, setLoadedStart] = React.useState<string | null>(null);
  const [visibleRange, setVisibleRange] = React.useState(initialCalendarRange);

  const handleViewRangeChange = React.useCallback((start: Date, end: Date) => {
    setVisibleRange(current => current.start.getTime() === start.getTime() && current.end.getTime() === end.getTime()
      ? current
      : { start, end });
  }, []);

  const rangeRef = React.useRef(visibleRange);
  rangeRef.current = visibleRange;
  // Each read is numbered; a slower response for a range the user has left is discarded.
  const latestRequest = React.useRef(0);
  React.useEffect(() => () => { latestRequest.current += 1; }, []);
  const fetchCalendarData = React.useCallback(async () => {
    const requestId = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      // The range on screen now: an action started before the calendar moved reloads this one, not the old one.
      const start = rangeRef.current.start.toISOString();
      const end = rangeRef.current.end.toISOString();
      const data = await getReservationCalendarWorkspace(start, end) as ReservationCalendarResponse['hotelReservationCalendar'];
      if (requestId !== latestRequest.current) return;

      const mappedReservations = (data.reservations || []).map((booking: any) => {
        return {
          id: booking.id,
          confirmationNumber: booking.confirmationNumber,
          guestName: booking.guestName,
          checkInDate: booking.checkInDate,
          checkOutDate: booking.checkOutDate,
          status: booking.status,
          source: booking.source,
          numberOfGuests: booking.numberOfGuests,
          totalAmount: booking.totalAmount,
          balanceDue: booking.balanceDue,
          roomId: booking.room?.id || null,
          roomNumber: booking.room?.roomNumber || null,
          roomTypeId: booking.roomType?.id || null,
          roomTypeName: booking.roomType?.name || null,
        };
      });

      setLoadedStart(start);
      setReservations(mappedReservations);
      setRooms(data.rooms || []);
      if (data.businessDate) setBusinessDate(String(data.businessDate));
      setTimeZone(data.timeZone || null);
    } catch (error) {
      if (requestId !== latestRequest.current) return;
      const message = error instanceof Error && error.message.trim() ? error.message : 'Unable to load reservation calendar data.';
      setError(message);
      toast.error('Reservation calendar unavailable', { description: message });
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchCalendarData();
  }, [fetchCalendarData, visibleRange]);

  // Show what was saved now; the reload that follows may fail.
  const showSaved = (bookingId: string, saved: Partial<ReservationCalendarItem>) => setReservations(current => current.map(item => item.id === bookingId ? { ...item, ...saved } : item));
  const noAnswer = (label: string) => toast.error('No answer about this reservation', { description: `${label}: it may have been saved. Check it before trying again.` });

  const handleUpdateStayDates = React.useCallback(async (bookingId: string, checkInDate: string, checkOutDate: string) => {
    const label = about(reservations, bookingId);
    try {
      const response = await amendReservationStayAction(bookingId, checkInDate, checkOutDate);
      if (response.ok) showSaved(bookingId, { checkInDate: response.data?.checkInDate || checkInDate, checkOutDate: response.data?.checkOutDate || checkOutDate });
      // Put a dragged stay back on its last read dates now; the reload below may fail and leave the refused ones showing.
      else setReservations(current => [...current]);
      await fetchCalendarData();
      if (response.ok) toast.success('Reservation dates updated', { description: `${label}: the stay dates were saved and conflict-checked.` });
      else toast.error('Unable to update dates', { description: `${label}: ${response.message}` });
    } catch (error) {
      console.error('Failed to update reservation dates:', error);
      setReservations(current => [...current]);
      await fetchCalendarData();
      noAnswer(label);
    }
  }, [fetchCalendarData, reservations]);

  const handleStatusChange = React.useCallback(async (bookingId: string, status: ReservationStatus) => {
    const label = about(reservations, bookingId);
    try {
      const response = await updateReservationStatusAction(bookingId, status);
      if (response.ok) showSaved(bookingId, { status: response.data.status });
      await fetchCalendarData();
      if (!response.ok) {
        toast.error('Status change refused', { description: `${label}: ${response.message}` });
        return;
      }
      const savedStatus: string = response.data.status;
      toast.success('Reservation updated', { description: savedStatus === 'cancellation_pending' ? `${label}: no-show policy was applied; the provider refund is pending.` : `${label}: status saved as ${savedStatus.replaceAll('_', ' ')}.` });
    } catch {
      await fetchCalendarData();
      noAnswer(label);
    }
  }, [fetchCalendarData, reservations]);

  const handleCancel = React.useCallback(async (bookingId: string) => {
    if (!window.confirm('Cancel this reservation and apply its snapshotted refund policy?')) return;
    const label = about(reservations, bookingId);
    try {
      const response = await cancelReservationAction(bookingId);
      if (response.ok && response.data?.status) showSaved(bookingId, { status: response.data.status });
      await fetchCalendarData();
      if (!response.ok) {
        toast.error('Cancellation refused', { description: `${label}: ${response.message}` });
        return;
      }
      toast.success('Cancellation recorded', { description: `${label}: the cancellation policy was applied to the folio and the room is released.` });
    } catch {
      await fetchCalendarData();
      noAnswer(label);
    }
  }, [fetchCalendarData, reservations]);

  return (
    <PlatformPage
      title="Reservations"
      description="Room-by-room stay calendar. Select a stay for details and desk actions, or drag it to change dates."
      meta={(
        <>
          <MetaItem icon={CalendarDays}>14-day view · {timeZoneLabel(timeZone)} business dates</MetaItem>
          <MetaItem icon={MousePointerClick}>Edges resize, body moves</MetaItem>
        </>
      )}
      actions={(
        <StaffReservationForm
          initialGuestId={searchParams?.get('guestId')}
          defaultOpen={searchParams?.get('new') === '1' || Boolean(searchParams?.get('guestId'))}
          onCreated={fetchCalendarData}
        />
      )}
    >
      {error ? <WorkspaceError message={error} onRetry={fetchCalendarData} title="Reservation calendar unavailable" /> : null}
      <ReservationCalendar
        businessDate={businessDate}
        timeZoneLabel={timeZoneLabel(timeZone)}
        reservations={reservations}
        rooms={rooms}
        loading={loading}
        loadedStart={loadedStart}
        readFailed={Boolean(error)}
        onRefresh={fetchCalendarData}
        onViewRangeChange={handleViewRangeChange}
        onUpdateStayDates={handleUpdateStayDates}
        onStatusChange={handleStatusChange}
        onCancel={handleCancel}
        initialSearch={searchParams?.get('search') || ''}
        initialDate={linkedDay(searchParams?.get('date'))}
      />
    </PlatformPage>
  );
}

export default ReservationsPage;
