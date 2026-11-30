import { list } from '@keystone-6/core'
import { allOperations } from '@keystone-6/core/access'
import {
  text,
  float,
  integer,
  json,
  select,
  timestamp,
  relationship,
  virtual,
} from '@keystone-6/core/fields'
import { graphql } from '@keystone-6/core'

import { isSignedIn, permissions } from '../access'
import { ensureBookingHasGuestAccess } from '../lib/guestBookingAccess'
import { trackingFields } from './trackingFields'
import { requiredRelationshipDb, requiredRelationshipHooks, restrictRelation } from './requiredRelationship'
import { canFilterBookings, canFilterGuests, canFilterPayments, canFilterRooms, canFilterUsers } from '../access'

// Generate a unique confirmation number
function generateConfirmationNumber(): string {
  const timestamp = Date.now().toString(36).toUpperCase()
  const random = Math.random().toString(36).substring(2, 6).toUpperCase()
  return `BK-${timestamp}-${random}`
}

export const Booking = list({
  db: {
    extendPrismaSchema: model => [
      'Booking_billingFolio',
      'Booking_groupBlock',
      'Booking_groupBlockAllocation',
    ].reduce((schema, relationName) => restrictRelation(schema, relationName), model).replace(
      '\n}',
      [
        '\n  @@index([status, checkInDate, checkOutDate], map: "Booking_status_stay_idx")',
        '  @@index([checkOutDate, status], map: "Booking_departure_status_idx")',
        '  @@index([holdExpiresAt, status], map: "Booking_hold_expiry_idx")',
        '}',
      ].join('\n'),
    ),
  },
  access: {
    operation: {
      query: permissions.canManageBookings,
      create: () => false,
      update: () => false,
      delete: () => false,
    },
  },
  ui: {
    labelField: 'confirmationNumber',
    hideCreate: true,
    hideDelete: true,
    listView: {
      initialColumns: ['confirmationNumber', 'guestName', 'checkInDate', 'checkOutDate', 'status', 'total'],
    },
    itemView: {
      defaultFieldMode: 'read',
    },
  },
  fields: {
    // Confirmation number (auto-generated)
    confirmationNumber: text({
      isIndexed: 'unique',
      label: 'Confirmation Number',
      ui: {
        description: 'Auto-generated booking confirmation number',
        createView: { fieldMode: 'hidden' },
        itemView: { fieldMode: 'read' },
      },
      hooks: {
        resolveInput({ operation, resolvedData }) {
          if (operation === 'create') {
            return generateConfirmationNumber()
          }
          return resolvedData.confirmationNumber
        },
      },
    }),

    // Guest information
    guestName: text({
      validation: { isRequired: true },
      label: 'Guest Name',
      ui: {
        description: 'Primary guest name',
      },
    }),
    guestEmail: text({
      label: 'Guest Email',
      ui: {
        description: 'Contact email for the booking',
      },
    }),
    guestPhone: text({
      label: 'Guest Phone',
      ui: {
        description: 'Contact phone number',
      },
    }),

    // Dates
    checkInDate: timestamp({
      validation: { isRequired: true },
      label: 'Check-In Date',
      ui: {
        description: 'Expected check-in date and time',
      },
    }),
    checkOutDate: timestamp({
      validation: { isRequired: true },
      label: 'Check-Out Date',
      ui: {
        description: 'Expected check-out date and time',
      },
    }),

    total: virtual({
      field: graphql.field({
        type: graphql.String,
        resolve(item: any) {
          try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: item.currencyCode || 'USD' }).format(Number(item.totalAmountMinor || 0) / 100) } catch { return '' }
        },
      }),
      ui: { listView: { fieldMode: 'read' } },
      label: 'Total',
    }),

    // Computed number of nights
    numberOfNights: virtual({
      field: graphql.field({
        type: graphql.Int,
        resolve(item: any) {
          if (item.checkInDate && item.checkOutDate) {
            const checkIn = new Date(item.checkInDate)
            const checkOut = new Date(item.checkOutDate)
            const diffTime = checkOut.getTime() - checkIn.getTime()
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
            return diffDays > 0 ? diffDays : 0
          }
          return 0
        },
      }),
      ui: {
        description: 'Calculated number of nights',
      },
    }),

    // Guest count
    numberOfGuests: integer({
      validation: { isRequired: true, min: 1 },
      defaultValue: 1,
      label: 'Number of Guests',
      ui: {
        description: 'Total number of guests',
      },
    }),
    numberOfAdults: integer({
      validation: { min: 1 },
      defaultValue: 1,
      label: 'Number of Adults',
    }),
    numberOfChildren: integer({
      validation: { min: 0 },
      defaultValue: 0,
      label: 'Number of Children',
    }),

    // Cents are authoritative. The float copies are kept in step for old readers and hidden from staff.
    roomRateMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Room rate' }),
    taxAmountMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Tax' }),
    feesAmountMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Fees' }),
    totalAmountMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Total' }),
    depositAmountMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Deposit' }),
    balanceDueMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Balance due' }),
    currencyCode: text({ validation: { isRequired: true }, defaultValue: 'USD' }),
    roomRate: float({ validation: { min: 0 }, label: 'Legacy Room Rate', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    taxAmount: float({ validation: { min: 0 }, defaultValue: 0, label: 'Legacy Tax Amount', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    feesAmount: float({ validation: { min: 0 }, defaultValue: 0, label: 'Legacy Fees Amount', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    totalAmount: float({ validation: { min: 0 }, label: 'Total Amount (superseded)', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    depositAmount: float({ validation: { min: 0 }, defaultValue: 0, label: 'Legacy Deposit Amount', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    balanceDue: float({ validation: { min: 0 }, label: 'Legacy Balance Due', ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } } }),
    ratePlan: relationship({ isFilterable: canFilterRooms, ref: 'RatePlan.bookings', ui: { displayMode: 'select', labelField: 'name' } }),
    pricingVersion: text({ defaultValue: 'legacy-v1' }),
    pricingRevision: integer({ validation: { isRequired: true, min: 1 }, defaultValue: 1 }),
    pricingSnapshot: json({ defaultValue: {} }),

    // Status
    status: select({
      type: 'string',
      access: {
        update: () => false,
      },
      options: [
        { label: 'Pending', value: 'pending' },
        { label: 'Confirmed', value: 'confirmed' },
        { label: 'Checked In', value: 'checked_in' },
        { label: 'Checked Out', value: 'checked_out' },
        { label: 'Cancellation Pending', value: 'cancellation_pending' },
        { label: 'Cancelled', value: 'cancelled' },
        { label: 'No Show', value: 'no_show' },
      ],
      defaultValue: 'pending',
      label: 'Status',
      ui: {
        description: 'Current booking status',
      },
    }),

    // Payment status
    paymentStatus: select({
      type: 'string',
      access: {
        update: () => false,
      },
      options: [
        { label: 'Unpaid', value: 'unpaid' },
        { label: 'Partial', value: 'partial' },
        { label: 'Paid', value: 'paid' },
        { label: 'Refunded', value: 'refunded' },
      ],
      defaultValue: 'unpaid',
      label: 'Payment Status',
    }),

    // Booking source
    source: select({
      type: 'string',
      options: [
        { label: 'Direct', value: 'direct' },
        { label: 'Website', value: 'website' },
        { label: 'Phone', value: 'phone' },
        { label: 'Walk In', value: 'walk_in' },
        { label: 'OTA', value: 'ota' },
        { label: 'Corporate', value: 'corporate' },
        { label: 'Group', value: 'group' },
      ],
      defaultValue: 'direct',
      label: 'Booking Source',
    }),

    // Special requests
    specialRequests: text({
      ui: {
        displayMode: 'textarea',
        description: 'Guest special requests and notes',
      },
      label: 'Special Requests',
    }),

    // Internal notes
    internalNotes: text({
      ui: {
        displayMode: 'textarea',
        description: 'Internal staff notes',
      },
      label: 'Internal Notes',
    }),
    guestAccessTokenHash: text({ isFilterable: false, isOrderable: false,
      isIndexed: true,
      access: {
        read: permissions.canManageBookings,
        create: permissions.canManageBookings,
        update: permissions.canManageBookings,
      },
      ui: {
        itemView: { fieldMode: 'hidden' },
        createView: { fieldMode: 'hidden' },
        listView: { fieldMode: 'hidden' },
      },
    }),
    guestAccessTokenIssuedAt: timestamp({ isFilterable: false, isOrderable: false,
      access: {
        read: permissions.canManageBookings,
        create: permissions.canManageBookings,
        update: permissions.canManageBookings,
      },
      ui: {
        itemView: { fieldMode: 'hidden' },
        createView: { fieldMode: 'hidden' },
        listView: { fieldMode: 'hidden' },
      },
    }),

    // Relationships
    roomAssignments: relationship({ isFilterable: canFilterBookings,
      ref: 'RoomAssignment.booking',
      many: true,
      ui: {
        displayMode: 'cards',
        cardFields: ['room', 'roomType', 'guestName', 'ratePerNightMinor'],
        inlineCreate: { fields: ['room', 'roomType', 'guestName', 'ratePerNightMinor', 'specialRequests'] },
        inlineEdit: { fields: ['room', 'roomType', 'guestName', 'ratePerNightMinor', 'specialRequests'] },
      },
      label: 'Room Assignments',
    }),

    // Guest profile relationship
    guestProfile: relationship({ isFilterable: canFilterGuests,
      ref: 'Guest.bookings',
      db: requiredRelationshipDb, hooks: requiredRelationshipHooks,
      ui: {
        displayMode: 'select',
        labelField: 'email',
      },
      label: 'Guest Profile',
    }),

    // Legacy guest relationship (for backwards compatibility with User)
    guest: relationship({ isFilterable: canFilterUsers,
      ref: 'User.bookings',
      ui: {
        displayMode: 'select',
        labelField: 'name',
      },
      label: 'User Account',
    }),

    folio: relationship({ isFilterable: canFilterPayments,
      ref: 'Folio.booking',
      ui: {
        displayMode: 'select',
        labelField: 'folioNumber',
        createView: { fieldMode: 'hidden' },
        itemView: { fieldMode: 'read' },
      },
      label: 'Primary Folio',
    }),

    billingFolio: relationship({ isFilterable: canFilterPayments,
      ref: 'Folio.billedBookings',
      ui: { displayMode: 'select', labelField: 'folioNumber' },
      label: 'Billing Folio',
    }),

    groupBlock: relationship({ isFilterable: canFilterBookings,
      ref: 'GroupBlock.bookings',
      ui: { displayMode: 'select', labelField: 'name' },
      label: 'Group Block',
    }),

    groupBlockAllocation: relationship({ isFilterable: canFilterBookings,
      ref: 'GroupBlockAllocation.bookings',
      ui: { displayMode: 'select', labelField: 'allocationKey' },
      label: 'Group Allocation',
    }),

    lineItems: relationship({ isFilterable: canFilterBookings,
      ref: 'ReservationLineItem.reservation',
      many: true,
      ui: {
        displayMode: 'cards',
        cardFields: ['type', 'description', 'totalPrice', 'date'],
        inlineCreate: { fields: [] },
        inlineEdit: { fields: [] },
      },
      label: 'Reservation Snapshot Lines',
    }),

    // Payments relationship
    payments: relationship({ isFilterable: canFilterPayments,
      ref: 'BookingPayment.booking',
      many: true,
      ui: {
        displayMode: 'cards',
        cardFields: ['paymentReference', 'amount', 'paymentType', 'status'],
        inlineCreate: { fields: ['paymentType', 'amount', 'paymentMethod', 'description'] },
        inlineEdit: { fields: ['paymentType', 'amount', 'paymentMethod', 'status', 'description'] },
      },
      label: 'Payments',
    }),
    paymentSessions: relationship({ isFilterable: canFilterPayments,
      ref: 'BookingPaymentSession.booking',
      many: true,
      ui: {
        displayMode: 'count',
      },
      label: 'Payment Sessions',
    }),
    paymentEvents: relationship({ isFilterable: canFilterPayments,
      ref: 'PaymentEvent.booking',
      many: true,
      ui: { displayMode: 'count' },
    }),
    refundIntents: relationship({ isFilterable: canFilterPayments,
      ref: 'RefundIntent.booking',
      many: true,
      ui: { displayMode: 'count' },
    }),
    modificationRequests: relationship({ isFilterable: canFilterBookings,
      ref: 'BookingModificationRequest.booking',
      many: true,
      ui: { displayMode: 'count' },
    }),

    // Timestamps
    holdExpiresAt: timestamp({ ui: { itemView: { fieldMode: 'read' } } }),
    confirmedAt: timestamp({
      label: 'Confirmed At',
      ui: {
        description: 'When the booking was confirmed',
      },
    }),
    checkedInAt: timestamp({
      label: 'Checked In At',
      ui: {
        description: 'Actual check-in time',
      },
    }),
    checkedOutAt: timestamp({
      label: 'Checked Out At',
      ui: {
        description: 'Actual check-out time',
      },
    }),
    cancelledAt: timestamp({
      label: 'Cancelled At',
      ui: {
        description: 'When the booking was cancelled',
      },
    }),
    ...trackingFields,
  },
  hooks: {
    beforeOperation: async ({ operation, resolvedData, item }) => {
      // Staff edit the cents fields (shown in dollars); keep the hidden dollar copies in step.
      if (resolvedData && (operation === 'create' || operation === 'update')) {
        for (const [minor, dollars] of [['roomRateMinor', 'roomRate'], ['taxAmountMinor', 'taxAmount'], ['feesAmountMinor', 'feesAmount'], ['totalAmountMinor', 'totalAmount'], ['depositAmountMinor', 'depositAmount'], ['balanceDueMinor', 'balanceDue']] as const) {
          if (Number.isSafeInteger((resolvedData as any)[minor]) && (resolvedData as any)[dollars] === undefined) (resolvedData as any)[dollars] = (resolvedData as any)[minor] / 100
        }
      }
      if (operation === 'update' && resolvedData.status) {
        const now = new Date().toISOString()
        // Auto-set timestamps based on status changes
        if (resolvedData.status === 'confirmed' && !item?.confirmedAt) {
          resolvedData.confirmedAt = now
        }
        if (resolvedData.status === 'checked_in' && !item?.checkedInAt) {
          resolvedData.checkedInAt = now
        }
        if (resolvedData.status === 'checked_out' && !item?.checkedOutAt) {
          resolvedData.checkedOutAt = now
        }
        if (resolvedData.status === 'cancelled' && !item?.cancelledAt) {
          resolvedData.cancelledAt = now
        }
      }
    },
    afterOperation: async ({ operation, item, context }) => {
      if (operation === 'create' && item?.id) {
        await ensureBookingHasGuestAccess(context, String(item.id))
      }
    },
  },
})
