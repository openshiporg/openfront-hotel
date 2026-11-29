import { list } from '@keystone-6/core'
import { allOperations } from '@keystone-6/core/access'
import {
  text,
  float,
  integer,
  select,
  checkbox,
  timestamp,
  relationship,
  json,
} from '@keystone-6/core/fields'

import { isSignedIn, permissions } from '../access'
import { trackingFields } from './trackingFields'
import { requiredRelationshipDb, requiredRelationshipHooks } from './requiredRelationship'
import { canFilterBookings, canFilterRooms } from '../access'

export const RatePlan = list({
  access: {
    operation: {
      query: permissions.canManageRooms,
      create: permissions.canManageRooms,
      update: permissions.canManageRooms,
      delete: permissions.canManageRooms,
    },
  },
  ui: {
    listView: {
      initialColumns: ['name', 'roomType', 'baseRateMinor', 'status', 'minimumStay'],
    },
    itemView: {
      defaultFieldMode: 'edit',
    },
  },
  fields: {
    // Basic information
    name: text({
      validation: { isRequired: true },
      isIndexed: 'unique',
      label: 'Rate Plan Name',
      ui: {
        description: 'e.g., Standard Rate, Weekend Special, Corporate Rate',
      },
    }),
    description: text({
      ui: {
        displayMode: 'textarea',
        description: 'Description of this rate plan',
      },
      label: 'Description',
    }),

    // Room type relationship
    roomType: relationship({ isFilterable: canFilterRooms,
      ref: 'RoomType.ratePlans',
      db: requiredRelationshipDb, hooks: requiredRelationshipHooks,
      ui: {
        displayMode: 'select',
        labelField: 'name',
      },
      label: 'Room Type',
    }),

    // Staff edit dollars (baseRate); cents (baseRateMinor) stay authoritative and are kept in step by resolveInput.
    baseRateMinor: integer({ validation: { isRequired: true, min: 0 }, defaultValue: 0, label: 'Nightly rate' }),
    currencyCode: text({ validation: { isRequired: true }, defaultValue: 'USD' }),
    baseRate: float({
      defaultValue: 0,
      validation: { isRequired: true, min: 0 },
      label: 'Nightly rate (USD)',
      ui: { createView: { fieldMode: 'hidden' }, itemView: { fieldMode: 'hidden' }, listView: { fieldMode: 'hidden' } },
    }),

    bookings: relationship({ isFilterable: canFilterBookings, access: { create: () => false, update: () => false }, ref: 'Booking.ratePlan', many: true, ui: { displayMode: 'count' } }),

    // Seasonal adjustments stored as JSON
    seasonalAdjustments: json({
      label: 'Seasonal Adjustments',
      ui: {
        description: 'JSON object with seasonal rate adjustments (e.g., { "summer": 1.2, "winter": 0.9 })',
        createView: { fieldMode: 'hidden' },
        itemView: { fieldMode: 'edit' },
      },
      defaultValue: {
        peak: 1.25,
        high: 1.15,
        regular: 1.0,
        low: 0.85,
      },
    }),

    // Stay requirements
    minimumStay: integer({
      validation: { min: 1 },
      defaultValue: 1,
      label: 'Minimum Stay',
      ui: {
        description: 'Minimum number of nights required',
      },
    }),
    maximumStay: integer({
      validation: { min: 1 },
      label: 'Maximum Stay',
      ui: {
        description: 'Maximum number of nights allowed (leave empty for no limit)',
      },
    }),

    // Booking window
    advanceBookingMin: integer({
      validation: { min: 0 },
      defaultValue: 0,
      label: 'Advance Booking Minimum (days)',
      ui: {
        description: 'Minimum days in advance required to book',
      },
    }),
    advanceBookingMax: integer({
      validation: { min: 0 },
      label: 'Advance Booking Maximum (days)',
      ui: {
        description: 'Maximum days in advance allowed to book',
      },
    }),

    // Cancellation policy
    cancellationPolicy: select({
      type: 'string',
      options: [
        { label: 'Flexible', value: 'flexible' },
        { label: 'Moderate', value: 'moderate' },
        { label: 'Strict', value: 'strict' },
        { label: 'Non-refundable', value: 'non_refundable' },
      ],
      defaultValue: 'moderate',
      label: 'Cancellation Policy',
      ui: {
        description: 'Cancellation policy for this rate',
      },
    }),

    // Meal plan
    mealPlan: select({
      type: 'string',
      options: [
        { label: 'Room Only', value: 'room_only' },
        { label: 'Breakfast Included', value: 'breakfast' },
        { label: 'Half Board', value: 'half_board' },
        { label: 'Full Board', value: 'full_board' },
        { label: 'All Inclusive', value: 'all_inclusive' },
      ],
      defaultValue: 'room_only',
      label: 'Meal Plan',
      ui: {
        description: 'Included meal plan',
      },
    }),

    // Validity period
    validFrom: timestamp({
      label: 'Valid From',
      ui: {
        description: 'Start date for this rate plan',
      },
    }),
    validTo: timestamp({
      label: 'Valid To',
      ui: {
        description: 'End date for this rate plan',
      },
    }),

    // Day restrictions
    applicableDays: json({
      label: 'Applicable Days',
      ui: {
        description: 'Days of week when this rate applies',
        createView: { fieldMode: 'hidden' },
        itemView: { fieldMode: 'edit' },
      },
      defaultValue: {
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: true,
        sunday: true,
      },
    }),

    // Status
    status: select({
      type: 'string',
      access: { update: () => false },
      options: [
        { label: 'Active', value: 'active' },
        { label: 'Inactive', value: 'inactive' },
        { label: 'Draft', value: 'draft' },
      ],
      defaultValue: 'draft',
      label: 'Status',
      ui: {
        description: 'Rate plan status',
      },
    }),

    // Flags
    isPublic: checkbox({
      access: { update: () => false },
      defaultValue: true,
      label: 'Public Rate',
      ui: {
        description: 'Available to all guests',
      },
    }),
    isPromotional: checkbox({
      defaultValue: false,
      label: 'Promotional Rate',
      ui: {
        description: 'Mark as promotional/special offer',
      },
    }),

    // Promo code
    promoCode: text({
      label: 'Promo Code',
      ui: {
        description: 'Required promo code to access this rate (if applicable)',
      },
    }),

    // Priority for rate selection
    priority: integer({
      defaultValue: 0,
      label: 'Priority',
      ui: {
        description: 'Higher priority rates are shown first (0 = default)',
      },
    }),

    ...trackingFields,
  },
  hooks: {
    // Reservations keep the rate they were sold on (amendments, modification requests and group
    // pickups read booking.ratePlanId); a rate with bookings is retired, not deleted.
    validateDelete: async ({ item, context, addValidationError }) => {
      const bookings = await context.prisma.booking.count({ where: { ratePlanId: String(item.id) } })
      if (bookings) addValidationError(`${bookings} ${bookings === 1 ? 'reservation was' : 'reservations were'} booked on this rate. Set it to Inactive instead of deleting it.`)
    },
    resolveInput: ({ resolvedData, inputData }) => ({
      ...resolvedData,
      // Staff type dollars; code paths write cents. Cents win when both are given; dollars convert exactly.
      ...(Number.isSafeInteger((inputData as any).baseRateMinor) ? { baseRate: resolvedData.baseRateMinor / 100 }
        : typeof (inputData as any).baseRate === 'number' && typeof resolvedData.baseRate === 'number' ? { baseRateMinor: Math.round(resolvedData.baseRate * 100), baseRate: Math.round(resolvedData.baseRate * 100) / 100 } : {}),
    }),
    validateInput: ({ resolvedData, item, addValidationError }) => {
      if (!item && resolvedData.status === 'active') addValidationError('Create a draft, then publish it through the approved rate lifecycle.');
      const economic = ['baseRateMinor', 'roomType', 'currencyCode', 'seasonalAdjustments', 'minimumStay', 'maximumStay', 'advanceBookingMin', 'advanceBookingMax', 'cancellationPolicy', 'mealPlan', 'validFrom', 'validTo', 'applicableDays', 'isPromotional', 'promoCode'];
      if (item?.status === 'active' && economic.some(field => resolvedData[field] !== undefined && JSON.stringify(resolvedData[field]) !== JSON.stringify(item[field]))) addValidationError('Unpublish the rate through the approved lifecycle before editing its economics, then publish the reviewed terms.');
      const promotional = resolvedData.isPromotional ?? item?.isPromotional ?? false;
      const promoCode = String(resolvedData.promoCode ?? item?.promoCode ?? '').trim();
      const currencyCode = String(resolvedData.currencyCode ?? item?.currencyCode ?? 'USD').trim().toUpperCase();
      const minimumStay = Number(resolvedData.minimumStay ?? item?.minimumStay ?? 1);
      const maximumStay = resolvedData.maximumStay ?? item?.maximumStay;
      if (currencyCode !== 'USD') {
        addValidationError('The bounded initial release supports USD rate plans only.');
      }
      if (promotional && !promoCode) {
        addValidationError('Promotional rate plans require a promo code. Public packages without a code should not be marked promotional.');
      }
      if (maximumStay !== null && maximumStay !== undefined && Number(maximumStay) < minimumStay) {
        addValidationError('Maximum stay cannot be shorter than minimum stay.');
      }
      const validFrom = resolvedData.validFrom ?? item?.validFrom;
      const validTo = resolvedData.validTo ?? item?.validTo;
      if (validFrom && validTo && new Date(validTo) < new Date(validFrom)) {
        addValidationError('Rate-plan validity end cannot precede its start.');
      }
    },
  },
})
