import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Reservation details: when keys, service cases or a relocation cannot be read, the desk must not say there are none; it must be
// possible to read them again; a saved change is not reported as failed; and an older read never puts back a guest's old status.
// The real components and pages. Hooks (with effects), form components and the server actions are in memory.
// Run: node --import tsx --test tests/reservation-details-recovery.test.ts
const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const P = 'features/platform/'
const compile = (file: string, ports: Record<string, any>): any => {
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports = {}
  // Icons and UI kit parts not named in `ports` render as an element with their own name.
  const kit = (id: string) => new Proxy({}, { get: (_, name) => name === '__esModule' ? true : name === 'default' ? id : String(name) })
  Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), { confirm: () => true })
  return exports
}
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props
  ? [node.props.title, node.props.message, node.props.feedback?.text, words(node.props.children)].filter(value => typeof value === 'string').join(' ')
  : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const offline = () => Promise.reject(new Error('offline'))

/** Mounts one component; `actions` are the server actions of every module it imports. */
async function mount(file: string, name: string, props: object, actions: Record<string, (...args: any[]) => any>) {
  const slots: any[] = [], toasts: string[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps?: unknown[]) => !slot || !deps || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  const module = compile(file, {
    react: { __esModule: true, default: React, ...React }, '../actions': actions, sonner: { toast: { success: (title: string) => toasts.push(title), error: (title: string) => toasts.push(title) } },
    'next/navigation': { useSearchParams: () => new URLSearchParams() },
    '@/lib/operationAttempt': { operationAttempt: async () => ({ key: crypto.randomUUID(), complete() {} }) },
    '@/lib/utils': { cn: () => '' },
    '@/features/platform/lib/actionOutcome': compile(`${P}lib/actionOutcome.ts`, {}),
    '@/features/platform/lib/format': new Proxy({}, { get: () => (value: unknown) => String(value) }),
  })
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module[name](props)
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  view(); await settle()
  const find = (match: (node: any) => boolean) => { const node = all(view()).find(match); assert.ok(node, 'control not shown'); return node }
  return {
    toasts, says: () => words(view()),
    part: (type: string) => find(node => node.type === type).props,
    has: (type: string) => all(view()).some(node => node.type === type),
    field: (label: string) => find(node => node.props['aria-label'] === label).props,
    type(label: string, value: string) { this.field(label).onChange({ target: { value } }) },
    button: (label: string) => find(node => node.type === 'Button' && words(node).trim() === label).props,
    async press(label: string) { const button = this.button(label); assert.ok(!button.disabled, `${label} is disabled`); button.onClick(); await settle() },
    async retry() { this.part('WorkspaceError').onRetry(); await settle() },
  }
}

const STAY = { bookingId: 'b1', checkInDate: '2026-12-25T15:00:00.000Z', checkOutDate: '2026-12-27T11:00:00.000Z' }
const register = { occupants: [{ id: 'o1', name: 'Ana Diaz' }], keys: [{ reference: 'TAG-7', occupantId: 'o1' }] }
const controls = (actions: Record<string, (...args: any[]) => any>) => mount(`${P}reservations/components/InHouseStayControls.tsx`, 'InHouseStayControls', STAY, actions)
const NO_KEYS = /No keys outstanding|No occupants registered|Nothing recorded yet/

test('keys and occupants: never "none" while unread or after a failed read, and the read can be tried again', async () => {
  const first = later<any>()
  const loading = await controls({ getStayRegisterAction: () => first.promise })
  assert.doesNotMatch(loading.says(), NO_KEYS); assert.match(loading.says(), /Loading occupants and keys/)
  first.resolve(register); await settle()
  assert.match(loading.says(), /TAG-7/)

  const reads = [offline, async () => register]
  const failed = await controls({ getStayRegisterAction: () => reads.shift()!() })
  assert.doesNotMatch(failed.says(), NO_KEYS); assert.match(failed.says(), /Occupants and keys could not be loaded offline/)
  assert.match(failed.says(), /Reprice remaining stay/)
  await failed.retry()
  assert.match(failed.says(), /TAG-7/); assert.equal(failed.has('WorkspaceError'), false)
})

test('occupant display: prior departures are not a never-used register', async () => {
  const previous = { id: 'past', name: 'Former', departedAt: '2026-12-26T10:00:00Z' }
  const left = await controls({ getStayRegisterAction: async () => ({ occupants: [previous], keys: [] }) })
  assert.match(left.says(), /No active occupants. See Registration and room history for departures./)
  assert.match(left.says(), /Former departed/)
  assert.doesNotMatch(left.says(), /No occupants registered yet|Nothing recorded yet/)
  const mixed = await controls({ getStayRegisterAction: async () => ({ occupants: [previous, ...register.occupants], keys: [] }) })
  assert.match(mixed.says(), /Ana Diaz/); assert.match(mixed.says(), /Former departed/)
  assert.doesNotMatch(mixed.says(), /No active occupants|No occupants registered yet/)
})

for (const first of ['empty', 'failure', 'populated']) {
  test('occupant display: older ' + first + ' retry cannot replace the latest register', async () => {
    const older = later<any>(), newest = later<any>(), asked: string[] = []
    const reads = [offline, () => older.promise, () => newest.promise, async () => register]
    const desk = await controls({ getStayRegisterAction: (id: string) => { asked.push(id); return reads.shift()!() } })
    const retry = desk.part('WorkspaceError').onRetry
    retry(); retry(); await settle()
    assert.deepEqual(asked, ['b1', 'b1', 'b1'])
    assert.match(desk.says(), /Loading occupants/); assert.equal(desk.has('WorkspaceError'), false)
    if (first === 'empty') {
      newest.resolve(register); await settle(); assert.match(desk.says(), /Ana Diaz/)
      older.resolve({ occupants: [], keys: [] }); await settle()
      assert.match(desk.says(), /Ana Diaz/); assert.doesNotMatch(desk.says(), /No occupants registered/)
    } else {
      if (first === 'failure') older.reject(new Error('Old failure'))
      else older.resolve(register)
      await settle(); assert.match(desk.says(), /Loading occupants/)
      assert.doesNotMatch(desk.says(), /Ana Diaz|Old failure|No occupants registered/)
      newest.reject(new Error('Latest failed')); await settle()
      assert.match(desk.says(), /Latest failed/); assert.doesNotMatch(desk.says(), /Ana Diaz/)
      await desk.retry(); assert.match(desk.says(), /Ana Diaz/)
    }
  })
}

test('keys and occupants: a stay that really has none still says so', async () => {
  const empty = await controls({ getStayRegisterAction: async () => ({ occupants: [], keys: [] }) })
  assert.match(empty.says(), /No occupants registered yet/); assert.match(empty.says(), /No keys outstanding/); assert.match(empty.says(), /Nothing recorded yet/)
})

test('an occupant that was saved is shown as saved when the read after it fails, and is not left to be sent again', async () => {
  const reads = [async () => ({ ...register, roomMoves: [{ fromRoomId: 'r1', toRoomId: 'r2', effectiveAt: 'x' }] }), offline]
  let sent = 0
  const desk = await controls({ getStayRegisterAction: () => reads.shift()!(), updateStayRegisterAction: async () => { sent++; return { ok: true, data: { ...register, occupants: [...register.occupants, { id: 'o2', name: 'Ben' }] } } } })
  desk.type('Occupant full name', 'Ben')
  await desk.press('Register')
  assert.match(desk.says(), /Stay register saved/); assert.doesNotMatch(desk.says(), /offline/)
  assert.match(desk.says(), /Ben/); assert.match(desk.says(), /r1 → r2/)
  assert.equal(desk.field('Occupant full name').value, ''); assert.equal(desk.button('Register').disabled, true); assert.equal(sent, 1)
})

test('a refused occupant keeps the entry, the reason and the keys on screen', async () => {
  const desk = await controls({ getStayRegisterAction: async () => register, updateStayRegisterAction: async () => ({ ok: false, message: 'Limit reached.' }) })
  desk.type('Occupant full name', 'Cy')
  await desk.press('Register')
  assert.match(desk.says(), /Limit reached\./); assert.match(desk.says(), /TAG-7/); assert.equal(desk.field('Occupant full name').value, 'Cy')
})

const towels = { id: 's1', category: 'guest_request', title: 'Extra towels', status: 'open', priority: 'normal' }
const service = (actions: Record<string, (...args: any[]) => any>) => mount(`${P}stay-service/components/StayServiceDesk.tsx`, 'StayServiceDesk', { bookingId: 'b1' }, actions)

test('service cases: a failed read is not "no open cases", can be tried again, and marks cases already shown', async () => {
  const reads = [offline, async () => [towels], offline]
  const desk = await service({ getStayServices: () => reads.shift()!(), saveStayService: async () => ({ ok: true, data: {} }) })
  assert.doesNotMatch(desk.says(), /No open service cases|Loading|\(0\)/); assert.match(desk.says(), /Service cases could not be loaded offline/)
  await desk.retry()
  assert.match(desk.says(), /Extra towels/); assert.match(desk.says(), /\(1\)/); assert.equal(desk.has('WorkspaceError'), false)
  await desk.press('Start')
  assert.match(desk.says(), /Service case saved/); assert.match(desk.says(), /Extra towels/); assert.match(desk.says(), /These cases may be out of date offline/)
  const none = await service({ getStayServices: async () => [] })
  assert.match(none.says(), /No open service cases/); assert.match(none.says(), /\(0\)/)
})

test('service cases: an older read that ends last does not replace a newer one', async () => {
  const slow = later<any>(), reads = [() => slow.promise, async () => [towels]]
  const desk = await service({ getStayServices: () => reads.shift()!(), saveStayService: async () => ({ ok: true, data: {} }) })
  desk.type('Service title', 'Extra towels')
  desk.part('form').onSubmit({ preventDefault() {} }); await settle()
  assert.match(desk.says(), /\(1\)/)
  slow.resolve([]); await settle()
  assert.match(desk.says(), /\(1\)/)
})

const arranged = { revision: 2, status: 'arranged', propertyName: 'Harbor Inn', costMinor: 5000 }
const relocation = (getRelocation: () => Promise<any>) => mount(`${P}relocations/components/RelocationPanel.tsx`, 'default', { bookingId: 'b1' }, { getRelocation })

test('relocation: unread is not "Not started" and cannot be recorded over; it can be read again', async () => {
  const reads = [offline, async () => arranged]
  const panel = await relocation(() => reads.shift()!())
  assert.match(panel.says(), /Relocation could not be loaded offline/); assert.doesNotMatch(panel.says(), /Record as/); assert.equal(panel.has('StatusPill'), false)
  await panel.retry()
  assert.equal(panel.field('Receiving property and address').value, 'Harbor Inn'); assert.equal(panel.button('Record as transferred').disabled, false)
  const waiting = await relocation(() => new Promise(() => {}))
  assert.match(waiting.says(), /Loading relocation/); assert.equal(waiting.has('StatusPill'), false)
  const fresh = await relocation(async () => null)
  assert.equal(fresh.part('StatusPill').label, 'Not started'); assert.equal(fresh.button('Record as requested').disabled, false)
})

const guest = (status: string) => ({ businessDate: '2026-12-25T00:00:00.000Z', reservations: [{ ...STAY, id: 'b1', guestName: 'Ana Diaz', status }], rooms: [] })
test('front desk: a refresh from before a check-in that ends last neither undoes it on screen nor reports a failure', async () => {
  for (const end of ['answers', 'fails'] as const) {
    const slow = later<any>(), reads = [async () => guest('confirmed'), () => slow.promise, async () => guest('checked_in')]
    const page = await mount(`${P}front-desk/screens/FrontDeskPage.tsx`, 'FrontDeskPage', {}, {
      getLastNightAudit: async () => null, getFrontDeskCanTakePayment: async () => true, refreshHotelOperationsAction: async () => {},
      getFrontDeskWorkspace: () => reads.shift()!(), updateFrontDeskBookingStatus: async (id: string, status: string) => ({ ok: true, data: { id, status } }),
    })
    const desk = () => page.part('FrontDesk')
    void desk().onStayChanged(); await settle()
    assert.equal(desk().loading, true)
    await desk().onStatusChange('b1', 'checked_in')
    assert.deepEqual([desk().reservations[0].status, desk().loading], ['checked_in', false])
    if (end === 'answers') slow.resolve(guest('confirmed')); else slow.reject(new Error('offline'))
    await settle()
    assert.deepEqual([desk().reservations[0].status, desk().loading, page.toasts, page.has('WorkspaceError')], ['checked_in', false, ['Reservation Updated'], false])
  }
})

test('front desk: a refresh that fails on its own is still reported and can be tried again', async () => {
  const reads = [offline, async () => guest('confirmed')], error = console.error
  console.error = () => {}
  try {
    const page = await mount(`${P}front-desk/screens/FrontDeskPage.tsx`, 'FrontDeskPage', {}, {
      getLastNightAudit: async () => null, getFrontDeskCanTakePayment: async () => true, refreshHotelOperationsAction: async () => {}, getFrontDeskWorkspace: () => reads.shift()!(),
    })
    assert.match(page.says(), /Front desk queue unavailable offline/)
    await page.retry()
    assert.deepEqual([page.has('WorkspaceError'), page.part('FrontDesk').reservations.length], [false, 1])
  } finally { console.error = error }
})

test('calendar: refused dates give way to the last read ones even when the reload fails', async () => {
  const reads = [async () => guest('confirmed'), offline], error = console.error
  console.error = () => {}
  try {
    const page = await mount(`${P}reservations/screens/ReservationsPage.tsx`, 'ReservationsPage', {}, {
      getReservationCalendarWorkspace: () => reads.shift()!(), amendReservationStayAction: async () => ({ ok: false, message: 'No rooms.' }),
    })
    const calendar = () => page.part('ReservationCalendar'), before = calendar().reservations
    await calendar().onUpdateStayDates('b1', '2026-12-28T15:00:00.000Z', '2026-12-30T11:00:00.000Z')
    // The calendar drops a dragged position when it is given a new list.
    assert.notEqual(calendar().reservations, before); assert.deepEqual(calendar().reservations, before)
    assert.ok(page.toasts.includes('Unable to update dates')); assert.equal(page.has('WorkspaceError'), true)
  } finally { console.error = error }
})

test('front desk: queues are not shown as empty when nothing was ever read, and stay on screen when a later refresh fails', async () => {
  const reads = [offline, async () => guest('confirmed'), offline], error = console.error
  console.error = () => {}
  try {
    const page = await mount(`${P}front-desk/screens/FrontDeskPage.tsx`, 'FrontDeskPage', {}, {
      getLastNightAudit: async () => null, getFrontDeskCanTakePayment: async () => true, refreshHotelOperationsAction: async () => {}, getFrontDeskWorkspace: () => reads.shift()!(),
    })
    assert.deepEqual([page.has('WorkspaceError'), page.has('FrontDesk')], [true, false])
    await page.retry()
    assert.deepEqual([page.has('WorkspaceError'), page.part('FrontDesk').reservations.length], [false, 1])
    void page.part('FrontDesk').onStayChanged(); await settle()
    assert.deepEqual([page.has('WorkspaceError'), page.part('FrontDesk').reservations.length], [true, 1])
  } finally { console.error = error }
})
