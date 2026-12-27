import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Front desk room assignment: only the room on screen is sent; one guest's answer does not unlock or change another's controls; and
// the page shows what was saved when the refresh fails, no answer comes back, or an earlier request is repeated.
// The real FrontDesk and FrontDeskPage. Hooks (with effects), the UI kit and the server actions are in memory.
// Run: node --import tsx --test tests/front-desk-room-assignment.test.ts
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const compile = (file: string, ports: Record<string, any>): any => {
  const { outputText } = ts.transpileModule(readFileSync(path.join(P, file), 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports = {}
  // Icons and UI kit parts not named in `ports` render as an element with their own name.
  const kit = (id: string) => new Proxy({}, { get: (_, name) => name === '__esModule' ? true : name === 'default' ? id : String(name) })
  Function('exports', 'require', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id))
  return exports
}
// The rows and the room picker are plain functions of their props, so they are drawn by calling them.
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : typeof node?.type === 'function' ? words(node.type(node.props)) : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { promise, resolve } }

function mount(file: string, name: string, props: any, actions: object = {}) {
  const slots: any[] = [], toasts: string[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  const toast = (title: string, more?: { description?: string }) => { toasts.push(`${title}: ${more?.description}`) }
  const module = compile(file, {
    react: { __esModule: true, default: React }, '../actions': actions, sonner: { toast: { success: toast, error: toast } }, 'next/navigation': { useRouter: () => ({}) }, '@/lib/utils': { cn: () => '' },
    '@/features/platform/lib/format': new Proxy({}, { get: () => (value: unknown) => String(value) }),
  })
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
  return { toasts, view, props }
}

const DAY = '2026-12-25'
const guest = (id: string, over = {}) => ({ id, confirmationNumber: id, guestName: id, checkInDate: DAY, checkOutDate: '2026-12-27', status: 'confirmed', roomNumber: null, roomTypeId: 'king', ...over })
const room = (roomNumber: string) => ({ id: `r${roomNumber}`, roomNumber, status: 'vacant', roomType: { id: 'king', name: 'King' } })

/** The queue; `sent` holds each room request, answered with answer(guest). */
function queue(reservations: any[], rooms: any[]) {
  const sent: string[] = [], answers = new Map<string, () => void>()
  const desk = mount('reservations/components/FrontDesk.tsx', 'FrontDesk', { reservations, availableRooms: rooms, businessDate: DAY,
    onStatusChange() {}, onAssignRoom: (id: string, roomId: string) => { sent.push(`${id} ${roomId}`); const wait = later<void>(); answers.set(id, () => wait.resolve()); return wait.promise } })
  const row = (id: string) => { const node = desk.view().find(item => item.type === 'li' && words(item).includes(id)); assert.ok(node, `${id} is not listed`); return node }
  const button = (id: string, label: string) => { const node = all(row(id)).find(item => item.type === 'Button' && words(item) === label); assert.ok(node, label); return node.props }
  const picker = (id: string) => all(row(id)).find(item => item.type === 'NativeSelect').props
  return { sent, props: desk.props, button, picker, says: (id: string) => words(row(id)), choose: (id: string, roomId: string) => picker(id).onChange({ target: { value: roomId } }),
    assign(id: string) { const { disabled, onClick } = button(id, 'Assign'); assert.ok(!disabled, 'Assign is disabled'); onClick() }, async answer(id: string) { answers.get(id)!(); await settle() } }
}
const GONE = /no longer ready\. Choose another/

test('a chosen room that a refresh removes is not sent; the desk is told and can choose another', async () => {
  const desk = queue([guest('Ana')], [room('101'), room('102')])
  desk.choose('Ana', 'r101')
  assert.deepEqual([desk.picker('Ana').value, desk.button('Ana', 'Assign').disabled], ['r101', false]); assert.doesNotMatch(desk.says('Ana'), GONE)
  desk.props.availableRooms = [room('102')]
  assert.deepEqual([desk.picker('Ana').value, desk.button('Ana', 'Assign').disabled], ['', true]); assert.match(desk.says('Ana'), GONE)
  desk.choose('Ana', 'r102')
  assert.doesNotMatch(desk.says('Ana'), GONE)
  desk.assign('Ana')
  assert.deepEqual(desk.sent, ['Ana r102'])
  // Its own refresh takes the room off the list just before the answer is handled.
  desk.props.availableRooms = [room('103')]
  assert.doesNotMatch(desk.says('Ana'), GONE)
  await desk.answer('Ana')
  assert.doesNotMatch(desk.says('Ana'), GONE)
})

test('each guest stays locked until their own answer', async () => {
  const desk = queue([guest('Ana'), guest('Ben')], [room('101'), room('102')])
  const locked = (id: string) => [desk.button(id, 'Assign').disabled, desk.button(id, 'Check in').disabled]
  desk.choose('Ana', 'r101'); desk.assign('Ana')
  desk.choose('Ben', 'r102')
  assert.deepEqual([locked('Ana'), locked('Ben')], [[true, true], [false, false]])
  desk.assign('Ben')
  assert.deepEqual([locked('Ana'), locked('Ben')], [[true, true], [true, true]])
  await desk.answer('Ana')
  assert.deepEqual([desk.button('Ana', 'Check in').disabled, locked('Ben')], [false, [true, true]])
  await desk.answer('Ben')
  assert.equal(desk.button('Ben', 'Check in').disabled, false)
})

test('a different room chosen while waiting stays chosen; the one that was sent is cleared', async () => {
  const desk = queue([guest('Ana')], [room('101'), room('102')])
  desk.choose('Ana', 'r101'); desk.assign('Ana'); desk.choose('Ana', 'r102')
  await desk.answer('Ana')
  assert.equal(desk.picker('Ana').value, 'r102')
  desk.assign('Ana'); await desk.answer('Ana')
  assert.equal(desk.picker('Ana').value, '')
})

const booking = (number: string | null, over = {}) => ({ ...guest('Ana'), room: number ? { id: `r${number}`, roomNumber: number, status: 'vacant' } : null, roomType: { id: 'king', name: 'King' }, ...over })
const board = (number: string | null, ...rooms: string[]) => async () => ({ businessDate: DAY, reservations: [booking(number), { ...booking(null), id: 'Ben' }], rooms: rooms.map(room) })
const offline = () => Promise.reject(new Error('offline'))
const saved = (...numbers: string[]) => async () => ({ ok: true, data: { id: 'Ana', roomAssignments: numbers.map(number => ({ room: { id: `r${number}`, roomNumber: number, status: 'occupied' } })) } })

/** The page: `reads` answer each board read, `answers` each room request. */
async function page(reads: Array<() => Promise<any>>, answers: Array<() => Promise<any>>) {
  const keys: string[] = []
  const desk = mount('front-desk/screens/FrontDeskPage.tsx', 'FrontDeskPage', {}, {
    getLastNightAudit: async () => null, getFrontDeskCanTakePayment: async () => true, refreshHotelOperationsAction: async () => {},
    getFrontDeskWorkspace: () => { const read = reads.shift(); assert.ok(read, 'unexpected read'); return read() },
    assignFrontDeskRoom: (_id: string, _room: string, key: string) => { keys.push(key); return answers.shift()!() },
  })
  await settle()
  const queueProps = () => desk.view().find(node => node.type === 'FrontDesk').props
  return { keys, toasts: desk.toasts, reads, rooms: () => queueProps().reservations.map((item: any) => item.roomNumber), free: () => queueProps().availableRooms.map((item: any) => item.roomNumber),
    failed: () => desk.view().some(node => node.type === 'WorkspaceError'), async assign(number: string) { const error = console.error; console.error = () => {}; try { await queueProps().onAssignRoom('Ana', `r${number}`); await settle() } finally { console.error = error } } }
}

test('a saved room is shown for that guest only, and is no longer offered, even when the refresh fails', async () => {
  const desk = await page([board(null, '101', '102'), offline], [saved('101')])
  await desk.assign('101')
  assert.deepEqual([desk.rooms(), desk.free(), desk.failed()], [['101', null], ['102'], true])
  assert.ok(desk.toasts.some(text => text.startsWith('Room Assigned')))
})

test('after a normal save or a refusal the refreshed board is shown', async () => {
  const done = await page([board(null, '101', '102'), board('101', '102')], [saved('101')])
  await done.assign('101')
  assert.deepEqual([done.rooms(), done.toasts], [['101', null], ['Room Assigned: The reservation now has a ready room assigned.']])
  const refused = await page([board(null, '101', '102'), board(null, '102')], [async () => ({ ok: false, message: 'Room 101 is occupied.' })])
  await refused.assign('101')
  assert.deepEqual([refused.rooms(), refused.free(), refused.toasts], [[null, null], ['102'], ['Unable to assign room: Room 101 is occupied.']])
})

test('no answer: the board is read again, the result is not called a failure, and a retry repeats the same request', async () => {
  const desk = await page([board(null, '101', '102'), board('101', '102'), board('101', '102')], [offline, saved('101')])
  await desk.assign('101')
  assert.deepEqual([desk.rooms(), desk.reads.length], [['101', null], 1])
  assert.equal(desk.toasts.length, 1); assert.match(desk.toasts[0], /^No answer about this room: It may have been assigned/)
  await desk.assign('101')
  assert.equal(desk.keys[0], desk.keys[1])
})

test('a repeated request that leaves the guest in another room is not called assigned, and the next try is a new request', async () => {
  const desk = await page([board('101', '102'), board('103', '102'), board('103', '102'), board('102')], [offline, saved('103'), saved('102')])
  await desk.assign('102'); await desk.assign('102')
  assert.equal(desk.toasts[1], 'Room not changed: This guest is in Room 103. Choose the room again to move them.')
  assert.deepEqual([desk.rooms(), desk.free()], [['103', null], ['102']])
  await desk.assign('102')
  assert.match(desk.toasts[2], /^Room Assigned/); assert.equal(desk.keys[0], desk.keys[1]); assert.notEqual(desk.keys[1], desk.keys[2])
  // A booking with several rooms counts as assigned when the requested one is among them.
  const several = await page([board(null, '101'), board('101')], [saved('201', '101')])
  await several.assign('101')
  assert.match(several.toasts[0], /^Room Assigned/)
})
