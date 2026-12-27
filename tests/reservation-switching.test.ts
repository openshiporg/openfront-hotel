import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Two similar bookings: while one waits for an answer the other keeps its own buttons, dates and messages; what was saved shows even
// if the reload fails; and a quote, a typed decision or a guest's details never carry over to a different stay, request or booking.
// The real pages, calendar, queue and booking form. Hooks (with effects), the UI kit and the server actions are in memory.
// Run: node --import tsx --test tests/reservation-switching.test.ts
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : typeof node?.type === 'function' ? words(node.type(node.props)) : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }
const offline = () => Promise.reject(new Error('offline'))

function mount(file: string, name: string, props: any, actions: object = {}) {
  const slots: any[] = [], toasts: string[] = []
  const listeners: Record<string, (event: any) => void> = {}
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  React.default = React; React.__esModule = true
  const toast = (title: string, more: { description: string }) => { toasts.push(`${title} | ${more.description}`) }
  // Icons and UI kit parts not named in `ports` render as an element with their own name.
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    const window = { confirm: () => true, addEventListener: (type: string, run: any) => { listeners[type] = run }, removeEventListener() {} }
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), window)
    return exports
  }
  const ports: Record<string, any> = {
    react: React, '../actions': actions, sonner: { toast: { success: toast, error: toast } }, '@/lib/utils': { cn: () => '' },
    'next/navigation': { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }, '@/features/platform/lib/status': { statusMeta: () => ({ label: '' }), TONE_DOT: {}, TONE_EDGE: {}, TONE_SURFACE: {} },
  }
  ports['@/features/platform/lib/format'] = { ...load('lib/format.ts'), formatMoney: String }
  ports['@/features/platform/lib/actionOutcome'] = load('lib/actionOutcome.ts')
  const module = load(file)
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module[name](props)
      effects.forEach(run => run())
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view()
  const find = (match: (node: any) => boolean) => view().find(match)?.props
  return { props, toasts, listeners, view, find, part: (type: string) => find(node => node.type === type), button: (label: string) => find(node => node.type === 'Button' && words(node).trim() === label),
    input: (id: string) => find(node => node.props.id === id), type(id: string, value: string) { this.input(id).onChange({ target: { value } }) } }
}

const stay = (id: string, over = {}) => ({ id, confirmationNumber: `C-${id}`, guestName: 'Ana Diaz', checkInDate: '2026-12-25T15:00:00.000Z', checkOutDate: '2026-12-27T11:00:00.000Z', status: 'confirmed', source: 'direct', numberOfGuests: 1, roomId: `r${id}`, roomNumber: id, roomTypeId: 'king', roomTypeName: 'King', ...over })

function calendar(over: object) {
  const desk = mount('reservations/components/ReservationCalendar.tsx', 'ReservationCalendar', { reservations: [stay('A'), stay('B')], rooms: ['A', 'B'].map(id => ({ id: `r${id}`, roomNumber: id })), initialDate: '2026-12-24', businessDate: '2026-12-25', onCancel() {}, ...over })
  const bar = (id: string) => desk.view().filter(node => node.props.role === 'button')[id === 'A' ? 0 : 1].props
  return { ...desk, bar, open: (id: string) => bar(id).onClick(), who: () => { const title = desk.view().find(node => node.type === 'SheetDescription'); return title ? words(title) : null },
    off: () => ['Check in', 'Mark no-show', 'Cancel'].map(label => desk.button(label).disabled) }
}

test('calendar: one guest\'s wait locks only that guest, and another answer does not unlock them', async () => {
  const waits: Record<string, ReturnType<typeof later<void>>> = { A: later(), B: later() }
  const desk = calendar({ onStatusChange: (id: string) => waits[id].promise, onUpdateStayDates: (id: string) => waits[id].promise })
  desk.open('A'); desk.button('Check in').onClick()
  assert.deepEqual([desk.off(), desk.button('Save dates').disabled], [[true, true, true], true])
  desk.open('B')
  assert.deepEqual([desk.who(), desk.off(), desk.button('Save dates').disabled], ['C-B', [false, false, false], false])
  desk.button('Save dates').onClick()
  assert.deepEqual([desk.off(), desk.button('Saving…').disabled], [[true, true, true], true])
  waits.B.resolve(); await settle()
  assert.deepEqual(desk.off(), [false, false, false])
  desk.open('A')
  assert.deepEqual(desk.off(), [true, true, true])
  waits.A.resolve(); await settle()
  assert.deepEqual(desk.off(), [false, false, false])
})

test('calendar: cancelling is locked while it waits', async () => {
  const wait = later<void>(); let cancelled = 0
  const desk = calendar({ onCancel: () => { cancelled++; return wait.promise } })
  desk.open('A'); desk.button('Cancel').onClick()
  assert.deepEqual([desk.off(), cancelled], [[true, true, true], 1])
  wait.resolve(); await settle()
  assert.deepEqual(desk.off(), [false, false, false])
})

test('calendar: details close when their stay leaves the calendar and do not open again by themselves', () => {
  const desk = calendar({})
  desk.open('A'); assert.equal(desk.who(), 'C-A')
  desk.props.reservations = [stay('B')]; assert.equal(desk.who(), null)
  desk.props.reservations = [stay('A'), stay('B')]; assert.equal(desk.who(), null)
  desk.open('B'); desk.props.reservations = [stay('A'), stay('B', { status: 'checked_in' })]
  assert.equal(desk.who(), 'C-B')
})

test('calendar: after a drag released off its bar, the next press opens the stay that was pressed', async () => {
  const desk = calendar({ onUpdateStayDates() {} }), press = { button: 0, clientX: 0, stopPropagation() {} }
  const grab = (id: string) => all(desk.view().filter(node => node.props.role === 'button')[id === 'A' ? 0 : 1]).filter(node => node.props.onMouseDown).at(-1).props
  desk.props.reservations = [stay('A'), stay('B', { status: 'checked_in' })]
  grab('A').onMouseDown(press); desk.view(); desk.listeners.mousemove({ clientX: 300 }); await desk.listeners.mouseup({})
  grab('B').onMouseDown(press); desk.open('B')
  assert.equal(desk.who(), 'C-B')
})

const board = (...reservations: any[]) => ({ businessDate: '2026-12-25T00:00:00.000Z', timeZone: 'UTC', rooms: [], reservations: reservations.map(({ roomNumber, roomId, ...item }) => ({ ...item, room: { id: roomId, roomNumber } })) })
const quiet = async (run: () => Promise<unknown>) => { const error = console.error; console.error = () => {}; try { await run(); await settle() } finally { console.error = error } }
const both = () => Promise.resolve(board(stay('A'), stay('B')))

async function page(kind: 'calendar' | 'desk', reads: Array<() => Promise<any>>, answer: () => Promise<any>) {
  const asked: string[] = [], read = (start = '') => { asked.push(start.slice(0, 10)); const next = reads.shift(); assert.ok(next, 'unexpected read'); return next() }
  const desk = kind === 'calendar'
    ? mount('reservations/screens/ReservationsPage.tsx', 'ReservationsPage', {}, { getReservationCalendarWorkspace: read, updateReservationStatusAction: answer, cancelReservationAction: answer, amendReservationStayAction: answer })
    : mount('front-desk/screens/FrontDeskPage.tsx', 'FrontDeskPage', {}, { getLastNightAudit: async () => null, getFrontDeskCanTakePayment: async () => true, refreshHotelOperationsAction: async () => {}, getFrontDeskWorkspace: () => read(), updateFrontDeskBookingStatus: answer, cancelFrontDeskBooking: answer, resolveFrontDeskModification: answer })
  await settle()
  const child = () => desk.part(kind === 'calendar' ? 'ReservationCalendar' : 'FrontDesk')
  return { ...desk, asked, child, status: () => child().reservations.map((item: any) => item.status) }
}

test('both pages: a saved status shows for that booking only when the reload fails, and messages name the booking', async () => {
  for (const kind of ['calendar', 'desk'] as const) {
    const desk = await page(kind, [both, offline, both], async () => ({ ok: true, data: { id: 'A', status: 'checked_in' } }))
    await quiet(() => desk.child().onStatusChange('A', 'checked_in'))
    assert.deepEqual([desk.status(), desk.part('WorkspaceError').message], [['checked_in', 'confirmed'], 'offline'])
    assert.match(desk.toasts.at(-1)!, /^Reservation updated \| Ana Diaz · C-A: status (saved as|set to) checked in\.$/i)
    const gone = await page(kind, [both, offline], async () => ({ ok: true, data: { id: 'B', status: 'cancelled' } }))
    await quiet(() => gone.child().onCancel('B'))
    assert.deepEqual(gone.status(), ['confirmed', 'cancelled']); assert.match(gone.toasts.at(-1)!, /^Cancellation recorded \| Ana Diaz · C-B: /)
  }
})

test('both pages: a refusal gives its reason and booking; no answer is read again and not called a refusal', async () => {
  for (const kind of ['calendar', 'desk'] as const) for (const act of ['onStatusChange', 'onCancel']) {
    const refused = await page(kind, [both, both], async () => ({ ok: false, message: 'Settle the folio.' }))
    await quiet(() => refused.child()[act]('B', 'no_show'))
    assert.deepEqual(refused.status(), ['confirmed', 'confirmed']); assert.match(refused.toasts[0], /(refused|Unable to update reservation) \| Ana Diaz · C-B: Settle the folio\.$/)
    const lost = await page(kind, [both, async () => board(stay('A', { status: 'checked_in' }), stay('B'))], offline)
    await quiet(() => lost.child()[act]('A', 'checked_in'))
    assert.deepEqual([lost.status(), lost.toasts], [['checked_in', 'confirmed'], ['No answer about this reservation | Ana Diaz · C-A: it may have been saved. Check it before trying again.']])
  }
})

test('reservations page: saved dates show when the reload fails; an unanswered change reads again', async () => {
  const dates = ['2026-12-28T15:00:00.000Z', '2026-12-30T11:00:00.000Z']
  const desk = await page('calendar', [both, offline], async () => ({ ok: true, data: { checkInDate: dates[0], checkOutDate: dates[1] } }))
  await quiet(() => desk.child().onUpdateStayDates('A', ...dates))
  assert.deepEqual(desk.child().reservations.map((item: any) => item.checkInDate.slice(0, 10)), ['2026-12-28', '2026-12-25'])
  assert.match(desk.toasts.at(-1)!, /^Reservation dates updated \| Ana Diaz · C-A: /)
  const refused = await page('calendar', [both, both], async () => ({ ok: false, message: 'No rooms.' }))
  await quiet(() => refused.child().onUpdateStayDates('B', ...dates))
  assert.deepEqual(refused.toasts, ['Unable to update dates | Ana Diaz · C-B: No rooms.'])
  const lost = await page('calendar', [both, both], offline)
  await quiet(() => lost.child().onUpdateStayDates('A', ...dates))
  assert.match(lost.toasts[0], /^No answer about this reservation \| Ana Diaz · C-A/)
})

test('reservations page: an answer that lands after the calendar moved reloads the dates on screen', async () => {
  const wait = later<any>(), desk = await page('calendar', [both, both, both], () => wait.promise)
  const change = desk.child().onStatusChange('A', 'checked_in')
  desk.child().onViewRangeChange(new Date('2027-01-07T00:00:00.000Z'), new Date('2027-01-21T00:00:00.000Z')); desk.view(); await settle()
  wait.resolve({ ok: true, data: { status: 'checked_in' } }); await change
  assert.deepEqual(desk.asked.slice(1), ['2027-01-07', '2027-01-07'])
})

test('front desk page: a change request says whether it was resolved, and names the booking', async () => {
  for (const [answer, result, message] of [
    [async () => ({ ok: true, data: {} }), true, /^Change request approved \| Ana Diaz · C-A: /], [async () => ({ ok: false, message: 'No rooms.' }), false, /^Unable to resolve request \| Ana Diaz · C-A: No rooms\.$/], [offline, false, /^No answer about this reservation \| Ana Diaz · C-A/],
  ] as const) {
    const desk = await page('desk', [both, both], answer); let resolved: unknown
    await quiet(async () => { resolved = await desk.child().onResolveModification('A', 'approved', '2026-12-26', '2026-12-28') })
    assert.equal(resolved, result); assert.match(desk.toasts[0], message)
  }
})

test('front desk: a refused decision keeps what was typed; a newer request from the guest starts from its own dates', async () => {
  const asks = (id: string, from: string, to: string) => stay('A', { hasPendingModificationRequest: true, pendingModificationRequest: { id, requestedCheckInDate: `${from}T15:00:00.000Z`, requestedCheckOutDate: `${to}T11:00:00.000Z` } })
  const answers = [false, true], sent: any[] = []
  const desk = mount('reservations/components/FrontDesk.tsx', 'FrontDesk', { reservations: [asks('q1', '2026-12-26', '2026-12-28')], businessDate: '2026-12-25', onResolveModification: async (...args: any[]) => { sent.push(args); return answers.shift() } })
  desk.part('FilterTabs').onChange('requests')
  const typed = () => ['in', 'out', 'note'].map(name => desk.input(`mod-${name}-A`).value)
  desk.type('mod-out-A', '2026-12-29'); desk.type('mod-note-A', 'Called')
  desk.button('Approve change').onClick(); await settle()
  assert.deepEqual(typed(), ['2026-12-26', '2026-12-29', 'Called'])
  desk.props.reservations = [asks('q2', '2027-01-10', '2027-01-12')]
  assert.deepEqual(typed(), ['2027-01-10', '2027-01-12', ''])
  desk.type('mod-note-A', 'Second'); desk.button('Approve change').onClick(); await settle()
  assert.deepEqual([sent[1].slice(2), typed()[2]], [['2027-01-10', '2027-01-12', 'Second'], ''])
})

test('new reservation: a quote for earlier entries is not shown, and the next booking starts without the last guest', async () => {
  const slow = later<any>(), quote = (total: number, quoteToken: string) => ({ ok: true, data: { ratePlanName: 'Flex', nights: 1, roomSubtotalMinor: total, taxAmountMinor: 0, feesAmountMinor: 0, totalAmountMinor: total, currencyCode: 'USD', cancellationPolicy: 'x', quoteToken } })
  const quotes = [() => slow.promise, async () => quote(50000, 'five')], sent: any[] = [], created = [{ ok: false, message: 'Sold out.' }, { ok: true, data: { confirmationNumber: 'N1' } }]
  const plan = { id: 'flex', name: 'Flex', baseRate: 1, currencyCode: 'USD', cancellationPolicy: 'x', mealPlan: 'x' }
  const form = mount('reservations/components/StaffReservationForm.tsx', 'StaffReservationForm', { defaultOpen: true }, { getStaffReservationOptions: async () => ({ roomTypes: [{ id: 'king', name: 'King', maxOccupancy: 2, ratePlans: [plan] }] }), getStaffReservationQuote: () => quotes.shift()!(), createStaffReservationAction: async (input: any) => { sent.push(input); return created.shift() } })
  await settle()
  const fresh = ['staffCheckIn', 'staffCheckOut'].map(id => form.input(id).value)
  for (const [id, value] of [['staffGuestName', 'Ana Diaz'], ['staffGuestEmail', 'ana@guest.com'], ['staffGuestPhone', '1'], ['staffAdults', '2'], ['staffNotes', 'VIP'], ['staffRequests', 'Cot'], ['staffCheckIn', '2027-01-01'], ['staffCheckOut', '2027-01-02']]) form.type(id, value)
  form.button('Quote & check availability').onClick(); form.type('staffCheckOut', '2027-01-06')
  slow.resolve(quote(10000, 'one')); await settle()
  assert.deepEqual([form.button('Create reservation').disabled, form.button('Quote & check availability').disabled], [true, false])
  form.button('Quote & check availability').onClick(); await settle()
  form.button('Create reservation').onClick(); await settle()
  assert.deepEqual([sent[0].quoteToken, sent[0].checkOutDate.slice(0, 10), form.input('staffGuestName').value], ['five', '2027-01-06', 'Ana Diaz'])
  form.button('Create reservation').onClick(); await settle()
  assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey)
  assert.deepEqual(['staffGuestName', 'staffGuestEmail', 'staffGuestPhone', 'staffNotes', 'staffRequests', 'staffAdults', 'staffCheckIn', 'staffCheckOut', 'staffRoomType'].map(id => form.input(id).value), ['', '', '', '', '', '1', ...fresh, 'king'])
})
