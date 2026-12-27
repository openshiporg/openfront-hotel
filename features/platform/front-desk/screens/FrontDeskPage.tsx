'use client';

import React from 'react';
import { CalendarCheck, CalendarDays, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FrontDesk } from '@/features/platform/reservations/components/FrontDesk';
import { toast } from 'sonner';
import { StaffReservationForm } from '@/features/platform/reservations/components/StaffReservationForm';
import { MetaItem, PlatformPage } from '@/features/platform/components/PlatformPage';
import { WorkspaceError } from '@/features/platform/components/WorkspaceControls';
import { formatStay, timeZoneLabel } from '@/features/platform/lib/format';
import {
  assignFrontDeskRoom,
  cancelFrontDeskBooking,
  getFrontDeskWorkspace,
  getLastNightAudit, getFrontDeskCanTakePayment,
  refreshHotelOperationsAction,
  type LastNightAudit,
  resolveFrontDeskModification,
  updateFrontDeskBookingStatus,
} from '../actions';

type FrontDeskStatus =
  | 'pending'
  | 'confirmed'
  | 'checked_in'
  | 'checked_out'
  | 'cancelled'
  | 'cancellation_pending'
  | 'no_show';

interface FrontDeskReservationItem {
  id: string;
  confirmationNumber: string;
  guestName: string;
  checkInDate: string;
  checkOutDate: string;
  status: FrontDeskStatus;
  numberOfGuests: number;
  totalAmount: number;
  balanceDue: number;
  source: string;
  internalNotes?: string | null;
  hasPendingModificationRequest: boolean;
  pendingModificationRequest?: {
    id: string;
    requestedCheckInDate?: string | null;
    requestedCheckOutDate?: string | null;
    guestMessage?: string | null;
  } | null;
  roomAssignments?: Array<{
    room?: { id: string; roomNumber: string; status?: string | null } | null;
    roomType?: { id: string; name: string } | null;
  }>;
}

interface FrontDeskRoomOption {
  id: string;
  roomNumber: string;
  status: string;
  roomType?: { id: string; name: string } | null;
}

interface FrontDeskResponse {
  hotelFrontDesk: {
    businessDate: string;
    timeZone?: string | null;
    reservations: FrontDeskReservationItem[];
    rooms: FrontDeskRoomOption[];
  };
}

// An answer can arrive while another guest is being served, so every message names its reservation.
function about(reservations: Array<{ id: string; guestName: string; confirmationNumber: string }>, bookingId: string) {
  const item = reservations.find(entry => entry.id === bookingId);
  return item ? `${item.guestName} · ${item.confirmationNumber}` : 'Reservation';
}

export function FrontDeskPage() {
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [reservations, setReservations] = React.useState<Array<{
    id: string;
    confirmationNumber: string;
    guestName: string;
    checkInDate: string;
    checkOutDate: string;
    status: FrontDeskStatus;
    numberOfGuests: number;
    totalAmount: number;
    balanceDue: number;
    source: string;
    internalNotes: string | null;
    hasPendingModificationRequest: boolean;
    pendingModificationRequest: {
      id: string;
      requestedCheckInDate?: string | null;
      requestedCheckOutDate?: string | null;
      guestMessage?: string | null;
    } | null;
    roomNumber: string | null;
    roomStatus: string | null;
    roomTypeId: string | null;
    roomTypeName: string | null;
  }>>([]);
  const [availableRooms, setAvailableRooms] = React.useState<FrontDeskRoomOption[]>([]);
  const [businessDate, setBusinessDate] = React.useState('');
  const [timeZone, setTimeZone] = React.useState<string | null>(null);
  const [lastAudit, setLastAudit] = React.useState<LastNightAudit>(null);
  const [canTakePayment, setCanTakePayment] = React.useState(false);

  // Each read is numbered; an older response must not put back a guest's previous status or room.
  const latestRequest = React.useRef(0);
  const fetchFrontDeskData = React.useCallback(async () => {
    const requestId = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      void getLastNightAudit().then(setLastAudit).catch(() => setLastAudit(null));
      void getFrontDeskCanTakePayment().then(setCanTakePayment).catch(() => setCanTakePayment(false));
      await refreshHotelOperationsAction();
      const data = await getFrontDeskWorkspace() as FrontDeskResponse['hotelFrontDesk'];
      if (requestId !== latestRequest.current) return;

      const mappedReservations = (data.reservations || []).map((booking: any) => {
        return {
          id: booking.id,
          confirmationNumber: booking.confirmationNumber,
          guestName: booking.guestName,
          checkInDate: booking.checkInDate,
          checkOutDate: booking.checkOutDate,
          status: booking.status,
          numberOfGuests: booking.numberOfGuests,
          totalAmount: booking.totalAmount,
          balanceDue: booking.balanceDue,
          source: booking.source,
          internalNotes: booking.internalNotes || null,
          hasPendingModificationRequest: Boolean(booking.hasPendingModificationRequest),
          pendingModificationRequest: booking.pendingModificationRequest || null,
          roomNumber: booking.room?.roomNumber || null,
          roomStatus: booking.room?.status || null,
          roomTypeId: booking.roomType?.id || null,
          roomTypeName: booking.roomType?.name || null,
        };
      });

      setReservations(mappedReservations);
      setAvailableRooms(data.rooms || []);
      setBusinessDate(data.businessDate || '');
      setTimeZone(data.timeZone || null);
    } catch (error) {
      if (requestId !== latestRequest.current) return;
      console.error('Failed to load front desk data:', error);
      const message = error instanceof Error ? error.message : 'Unable to load front desk reservations.';
      setError(message);
      toast.error('Front desk unavailable', { description: message });
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchFrontDeskData();
  }, [fetchFrontDeskData]);

  const attemptKeys = React.useRef(new Map<string, string>());
  const attemptKey = (intent: string) => {
    if (!attemptKeys.current.has(intent)) attemptKeys.current.set(intent, crypto.randomUUID());
    return attemptKeys.current.get(intent)!;
  };

  // Show what was saved now; the refresh that follows may fail.
  const showStatus = (bookingId: string, status?: string) => { if (status) setReservations(current => current.map(item => item.id === bookingId ? { ...item, status: status as FrontDeskStatus } : item)); };
  const noAnswer = (label: string) => toast.error('No answer about this reservation', { description: `${label}: it may have been saved. Check it before trying again.` });

  const handleStatusChange = React.useCallback(async (bookingId: string, status: FrontDeskStatus) => {
    const label = about(reservations, bookingId);
    try {
      const response = await updateFrontDeskBookingStatus(bookingId, status, attemptKey(`status:${bookingId}:${status}`));
      if (response.ok) showStatus(bookingId, response.data.status);
      await fetchFrontDeskData();
      if (!response.ok) {
        toast.error('Unable to update reservation', { description: `${label}: ${response.message}` });
        return;
      }
      const savedStatus = response.data.status;
      toast.success('Reservation Updated', { description: savedStatus === 'cancellation_pending' ? `${label}: no-show policy was applied; the provider refund is pending.` : `${label}: status set to ${savedStatus.replaceAll('_', ' ')}.` });
    } catch (error) {
      console.error('Failed to update booking status:', error);
      await fetchFrontDeskData();
      noAnswer(label);
    }
  }, [fetchFrontDeskData, reservations]);

  const handleCancel = React.useCallback(async (bookingId: string) => {
    if (!window.confirm('Cancel this reservation and apply the booked refund policy?')) return;
    const label = about(reservations, bookingId);
    try {
      const response = await cancelFrontDeskBooking(bookingId, attemptKey(`cancel:${bookingId}`));
      if (response.ok) showStatus(bookingId, response.data?.status);
      await fetchFrontDeskData();
      if (!response.ok) {
        toast.error('Cancellation refused', { description: `${label}: ${response.message}` });
        return;
      }
      toast.success('Cancellation recorded', { description: `${label}: the cancellation policy was applied to the folio and the room is released.` });
    } catch {
      await fetchFrontDeskData();
      noAnswer(label);
    }
  }, [fetchFrontDeskData, reservations]);

  const handleResolveModification = React.useCallback(async (
    bookingId: string,
    decision: 'approved' | 'declined',
    checkInDate?: string,
    checkOutDate?: string,
    staffNote?: string
  ) => {
    const label = about(reservations, bookingId);
    try {
      const booking = reservations.find(item => item.id === bookingId);
      const preserveTime = (original: string | undefined, datePart: string | undefined) => {
        if (!original || !datePart) return null;
        const [year, month, day] = datePart.split('-').map(Number);
        const value = new Date(original);
        value.setUTCFullYear(year, month - 1, day);
        return value.toISOString();
      };
      const response = await resolveFrontDeskModification({
        bookingId,
        decision,
        checkInDate: preserveTime(booking?.checkInDate, checkInDate),
        checkOutDate: preserveTime(booking?.checkOutDate, checkOutDate),
        staffNote: staffNote || null,
        idempotencyKey: attemptKey(JSON.stringify({ bookingId, decision, checkInDate, checkOutDate, staffNote })),
      });
      await fetchFrontDeskData();
      if (!response.ok) {
        toast.error('Unable to resolve request', { description: `${label}: ${response.message}` });
        return false;
      }
      attemptKeys.current.delete(JSON.stringify({ bookingId, decision, checkInDate, checkOutDate, staffNote }));
      toast.success(decision === 'approved' ? 'Change request approved' : 'Change request declined', { description: decision === 'approved'
          ? `${label}: reservation dates were updated and the request was recorded.`
          : `${label}: the guest request was marked as declined in staff notes.` });
      return true;
    } catch (error) {
      console.error('Failed to resolve modification request:', error);
      await fetchFrontDeskData();
      noAnswer(label);
      return false;
    }
  }, [fetchFrontDeskData, reservations]);

  const handleRoomAssignment = React.useCallback(async (bookingId: string, roomId: string) => {
    try {
      const response = await assignFrontDeskRoom(bookingId, roomId, attemptKey(`assign:${bookingId}:${roomId}`));
      const savedRooms = response.ok ? ((response.data?.roomAssignments || []) as NonNullable<FrontDeskReservationItem['roomAssignments']>).flatMap(item => item.room ? [item.room] : []) : [];
      const savedRoom = savedRooms.find(room => room.id === roomId);
      if (savedRoom) {
        // Show the saved room now; the refresh below may fail and leave the guest looking unassigned.
        setReservations(current => current.map(item => item.id === bookingId ? { ...item, roomNumber: savedRoom.roomNumber, roomStatus: savedRoom.status || null } : item));
        setAvailableRooms(current => current.filter(room => room.id !== roomId));
      }
      await fetchFrontDeskData();
      if (!response.ok) {
        toast.error('Unable to assign room', { description: response.message });
        return;
      }
      attemptKeys.current.delete(`assign:${bookingId}:${roomId}`);
      // Repeating an earlier unanswered request returns the booking as it is now, which may be another room.
      if (savedRooms.length && !savedRoom) {
        toast.error('Room not changed', { description: `This guest is in Room ${savedRooms[0].roomNumber}. Choose the room again to move them.` });
        return;
      }
      toast.success('Room Assigned', { description: 'The reservation now has a ready room assigned.' });
    } catch (error) {
      console.error('Failed to assign room:', error);
      await fetchFrontDeskData();
      toast.error('No answer about this room', { description: 'It may have been assigned. Check the guest\u2019s room before trying again.' });
    }
  }, [fetchFrontDeskData]);

  return (
    <PlatformPage
      title="Front Desk"
      description="Arrivals, in-house guests, departures and guest change requests for the property business date."
      meta={(
        <>
          <MetaItem icon={CalendarDays}>Business date {businessDate ? formatStay(businessDate, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '—'} ({timeZoneLabel(timeZone)})</MetaItem>
          <MetaItem icon={CalendarCheck}>
            {lastAudit
              ? `Night audit last closed ${formatStay(lastAudit.businessDate, { month: 'short', day: 'numeric' })} · ${lastAudit.automatic ? 'automatically' : 'by staff'} ${new Date(lastAudit.completedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: lastAudit.timeZone })}`
              : 'Each day closes after 3:00 AM property time'}
          </MetaItem>
          <MetaItem>Window ±7 days</MetaItem>
        </>
      )}
      actions={(
        <>
          <Button variant="outline" size="sm" onClick={fetchFrontDeskData} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" />Refresh
          </Button>
          <StaffReservationForm onCreated={fetchFrontDeskData} />
        </>
      )}
    >
      {error ? <WorkspaceError message={error} onRetry={fetchFrontDeskData} title="Front desk queue unavailable" /> : null}
      {/* Nothing has been read yet: empty queues would say that nobody is due. */}
      {error && !businessDate ? null : <FrontDesk
        reservations={reservations}
        availableRooms={availableRooms}
        businessDate={businessDate}
        canTakePayment={canTakePayment}
        loading={loading}
        onStatusChange={handleStatusChange}
        onAssignRoom={handleRoomAssignment}
        onCancel={handleCancel}
        onStayChanged={fetchFrontDeskData}
        onResolveModification={handleResolveModification}
      />}
    </PlatformPage>
  );
}
