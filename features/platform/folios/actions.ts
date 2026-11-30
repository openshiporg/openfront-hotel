'use server';

import { randomUUID } from 'node:crypto';

import { keystoneClient } from '@/features/dashboard/lib/keystoneClient';
import { safeActionMessage } from '@/features/platform/lib/safeGraphQLError';
import {
  boundedEnum,
  boundedId,
  boundedInteger,
  boundedIsoDate,
  boundedText,
  requireActionData,
  toActionResult,
} from '@/features/platform/lib/actionResult';

const FOLIO_WORKSPACE = String.raw`
  query GetFolioWorkspace($bookingId: ID) {
    hotelNightAuditOperations(propertyKey: "the-alder-house") {
      currentBusinessDate
      runs { id businessDate status postedEntryCount existingEntryCount debitMinor completedAt }
    }
    hotelFolioOperations(propertyKey: "the-alder-house", bookingId: $bookingId) {
      targetFolioId targetMissing
      overdueExceptions { id confirmationNumber guestName checkOutDate status balanceDue }
      missedArrivals { id confirmationNumber guestName checkInDate checkOutDate status balanceDue }
      openDueMinor
      folios {
        id folioNumber status currencyCode openedAt debitMinor creditMinor balanceMinor settlementBookingId groupBlock { id name }
        booking { id confirmationNumber guestName checkInDate checkOutDate status balanceDueMinor }
        entries {
          id postingKey entryType direction amountMinor currencyCode description
          serviceDate postedAt sourceType taxCategorySnapshot reversesId reversedById
        }
      }
    }
  }
`;

const RUN_NIGHT_AUDIT = String.raw`
  mutation RunHotelNightAudit($businessDate: DateTime!, $idempotencyKey: String!) {
    runHotelNightAudit(propertyKey: "the-alder-house", businessDate: $businessDate, idempotencyKey: $idempotencyKey) {
      id businessDate status postedEntryCount existingEntryCount debitMinor completedAt
    }
  }
`;
const POST_ENTRY = String.raw`mutation($bookingId:ID!,$key:String!,$type:String!,$direction:String!,$amount:Int!,$description:String!,$approvalId:ID){postFolioEntry(bookingId:$bookingId,postingKey:$key,entryType:$type,direction:$direction,amountMinor:$amount,currencyCode:"USD",description:$description,approvalId:$approvalId){folioId entryId balanceMinor replayed}}`;
const RECORD_PAYMENT = String.raw`mutation($bookingId:ID!,$key:String!,$amount:Int!,$method:String!,$description:String!){recordBookingPayment(bookingId:$bookingId,postingKey:$key,amountMinor:$amount,currencyCode:"USD",paymentMethod:$method,description:$description){folioId entryId balanceMinor replayed}}`;
const CLOSE_FOLIO = String.raw`mutation($bookingId:ID!,$key:String!){closeReconciledFolio(bookingId:$bookingId,idempotencyKey:$key){folioId status balanceMinor replayed}}`;
const REVERSE_ENTRY = String.raw`mutation($entryId:ID!,$key:String!,$reason:String!,$approvalId:ID){reverseFolioEntry(entryId:$entryId,postingKey:$key,reason:$reason,approvalId:$approvalId){folioId entryId balanceMinor replayed}}`;
const RESOLVE_OVERDUE = String.raw`mutation($bookingId:ID!,$key:String!,$reason:String!,$approvalId:ID){resolveOverdueCheckedInBooking(bookingId:$bookingId,idempotencyKey:$key,reason:$reason,approvalId:$approvalId){bookingId folioId status folioStatus writtenOffMinor replayed}}`;

const MISSED_NO_SHOW = String.raw`mutation($bookingId:ID!,$key:String!){updateBookingStatus(bookingId:$bookingId,status:"no_show",idempotencyKey:$key){id status}}`;
const MISSED_CANCEL = String.raw`mutation($bookingId:ID!,$key:String!){cancelBooking(bookingId:$bookingId,refundReason:"Cancelled after the stay dates passed",idempotencyKey:$key){id status}}`;
const READINESS = String.raw`query HotelReadiness { hotelReadiness }`;

/** The business-date flag from deployment readiness; `null` when it could not be read. */
export async function getBusinessDateReadiness(): Promise<boolean | null> {
  const response = await keystoneClient<{ hotelReadiness: { checks?: { businessDate?: unknown } } }>(READINESS);
  const flag = response.success ? response.data.hotelReadiness?.checks?.businessDate : undefined;
  return typeof flag === 'boolean' ? flag : null;
}

export async function getFolioWorkspace(bookingId?: string | null) {
  const response = await keystoneClient<any>(FOLIO_WORKSPACE, { bookingId: bookingId ? boundedId(bookingId, 'Booking ID') : null });
  return requireActionData(response);
}

export async function runNightAuditAction(businessDate: string) {
  return toActionResult(async () => {
    const response = await keystoneClient<any>(RUN_NIGHT_AUDIT, {
      businessDate: boundedIsoDate(businessDate, 'Business date'),
      idempotencyKey: randomUUID(),
    });
    return requireActionData(response).runHotelNightAudit;
  });
}

export async function recordFolioPaymentAction(input: {
  idempotencyKey: string; bookingId: string; amountMinor: number; method: string; description: string;
}) {
  return toActionResult(async () => {
    const response = await keystoneClient<any>(RECORD_PAYMENT, {
      bookingId: boundedId(input.bookingId, 'Booking ID'),
      key: `operator:payment:${boundedText(input.idempotencyKey, 'Attempt key', 100, true)}`,
      amount: boundedInteger(input.amountMinor, 'Amount', { min: 1 }),
      method: boundedEnum(input.method, 'Payment method', ['cash', 'credit_card', 'debit_card', 'bank_transfer', 'check'] as const),
      description: boundedText(input.description, 'Description', 500, true),
    });
    return requireActionData(response).recordBookingPayment;
  });
}

export async function postFolioEntryAction(input: {
  approvalId?: string; idempotencyKey: string; bookingId: string; amountMinor: number; direction: string; description: string;
}) {
  return toActionResult(async () => {
    const direction = boundedEnum(input.direction, 'Direction', ['debit', 'credit'] as const);
    const response = await keystoneClient<any>(POST_ENTRY, {
      bookingId: boundedId(input.bookingId, 'Booking ID'),
      key: `operator:entry:${boundedText(input.idempotencyKey, 'Attempt key', 100, true)}`,
      amount: boundedInteger(input.amountMinor, 'Amount', { min: 1 }),
      type: direction === 'debit' ? 'addon' : 'adjustment',
      direction,
      approvalId: input.approvalId?.trim() ? boundedId(input.approvalId, 'Approval ID') : null,
      description: boundedText(input.description, 'Description', 500, true),
    });
    return requireActionData(response).postFolioEntry;
  });
}

export async function closeReconciledFolioAction(bookingId: string) {
  return toActionResult(async () => {
    const response = await keystoneClient<any>(CLOSE_FOLIO, {
      bookingId: boundedId(bookingId, 'Booking ID'), key: randomUUID(),
    });
    return requireActionData(response).closeReconciledFolio;
  });
}

export async function reverseFolioEntryAction(entryId: string, reason: string, idempotencyKey: string, approvalId?: string) {
  try {
    const response = await keystoneClient<any>(REVERSE_ENTRY, {
      entryId: boundedId(entryId, 'Entry ID'),
      key: `operator:reverse:${boundedText(idempotencyKey, 'Attempt key', 100, true)}`,
      reason: boundedText(reason, 'Reason', 500, true),
    approvalId: approvalId?.trim() ? boundedId(approvalId, 'Approval ID') : null,
    });
    return { ok: true as const, data: requireActionData(response).reverseFolioEntry };
  } catch (error) {
    return {
      ok: false as const,
      message: safeActionMessage(error, 'The entry was not reversed. Refresh the folio; it may already have a compensating entry.'),
    };
  }
}

/** A stay that never arrived and is past departure: mark it no-show (policy fee applies) or cancel it. */
export async function resolveMissedArrivalAction(bookingId: string, outcome: 'no_show' | 'cancel', idempotencyKey: string) {
  return toActionResult(async () => {
    const response = await keystoneClient<any>(outcome === 'no_show' ? MISSED_NO_SHOW : MISSED_CANCEL, {
      bookingId: boundedId(bookingId, 'Booking ID'),
      key: `operator:missed-arrival:${outcome}:${boundedText(idempotencyKey, 'Attempt key', 100, true)}`,
    });
    const data = requireActionData(response);
    return data.updateBookingStatus || data.cancelBooking;
  });
}

export async function resolveOverdueStayAction(bookingId: string, reason: string, idempotencyKey: string, approvalId?: string) {
  return toActionResult(async () => {
    const response = await keystoneClient<any>(RESOLVE_OVERDUE, {
      bookingId: boundedId(bookingId, 'Booking ID'),
      key: `operator:overdue:${boundedText(idempotencyKey, 'Attempt key', 100, true)}`,
      reason: boundedText(reason, 'Reason', 500, true),
      approvalId: approvalId?.trim() ? boundedId(approvalId, 'Approval ID') : null,
    });
    return requireActionData(response).resolveOverdueCheckedInBooking;
  });
}
