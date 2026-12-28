import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Exercise calendar reads and date controls only, with the switching suite's inert hook pattern.
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : typeof node?.type === 'function' ? words(node.type(node.props)) : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
function mount(file: string, name: string, props: any, actions: object = {}) {
  const slots: any[] = [], toasts: string[] = []
  // No browser events or reservation commands are invoked.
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
    const window = { addEventListener() {}, removeEventListener() {} }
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
  const render = () => {
    index = 0; changed = false; effects = []
    const tree = module[name](props)
    effects.forEach(run => run())
    return tree
  }
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      const tree = render()
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view()
  const find = (match: (node: any) => boolean) => view().find(match)?.props
  return { props, render, view, find, part: (type: string) => find(node => node.type === type),
    button: (label: string) => find(node => node.type === 'Button' && words(node).trim() === label) }
}

const iso = (day: string) => day + 'T00:00:00.000Z'
const plus = (day: Date, n: number) => new Date(day.getTime() + n * 86400000)
function calendar(over: object = {}) {
  const ranges: Date[][] = []
  const desk = mount('reservations/components/ReservationCalendar.tsx', 'ReservationCalendar', {
    rooms: [], reservations: [], onViewRangeChange: (start: Date, end: Date) => ranges.push([start, end]), ...over,
  })
  return { ...desk, ranges, range: () => ranges[ranges.length - 1],
    move: (way: string) => desk.find(n => n.props['aria-label'] === way + ' two weeks').onClick,
    says: () => words(desk.view()[0]),
  }
}
const start = '2026-12-25'
const room = { id: 'a', roomNumber: '101' }
const long = { id: 'x', guestName: 'Juniper', confirmationNumber: 'X', roomId: 'a', checkInDate: start, checkOutDate: '2027-01-12', status: 'confirmed' }

test('first load and failure are not zero stays or an empty property', () => {
  const p = calendar({ loading: true, loadedStart: null })
  assert.match(p.says(), /Loading calendar/); assert.doesNotMatch(p.says(), /stays in view/)
  assert.ok(p.button('Today').disabled); assert.equal(p.find(n => n.props['aria-current'] === 'date'), undefined)
  p.props.loading = false; p.props.readFailed = true
  assert.match(p.says(), /Calendar unavailable/); assert.equal(p.part('WorkspaceEmpty'), undefined)
  p.props.readFailed = false; p.props.loadedStart = p.range()[0].toISOString()
  assert.equal(p.part('WorkspaceEmpty').title, 'No rooms configured'); assert.match(p.says(), /0 stays in view/)
  p.move('Next')(); assert.equal(p.part('WorkspaceEmpty'), undefined); assert.match(p.says(), /Loading calendar/)
  p.move('Previous')(); assert.equal(p.part('WorkspaceEmpty').title, 'No rooms configured')
  p.props.loading = true; assert.equal(p.part('WorkspaceEmpty'), undefined)
  p.props.loading = false; p.props.readFailed = true; assert.equal(p.part('WorkspaceEmpty'), undefined)
})

for (const [way, days] of [['Previous', -14], ['Next', 14]] as const) {
  test(way + ' during initial loading takes priority over a late property date', () => {
    const p = calendar({ loading: true, loadedStart: null }); const [first] = p.range()
    const move = p.move(way); move(); move(); p.view()
    assert.deepEqual(p.range(), [plus(first, 2 * days), plus(first, 2 * days + 14)])
    p.props.businessDate = '2024-02-23'; p.view(); assert.deepEqual(p.range()[0], plus(first, 2 * days))
    assert.equal(p.button('Today').disabled, false); p.button('Today').onClick(); p.view()
    assert.deepEqual(p.range(), [new Date('2024-02-23'), new Date('2024-03-08')])
    assert.equal(p.find(n => n.props['aria-current'] === 'date')?.title, 'Feb 23, 2024')
    assert.match(p.says(), /Feb 23 – Mar 7, 2024/); assert.ok(p.find(n => n.props.title === 'Feb 29, 2024'))
  })
}

test('untouched opening follows the property once; a linked date stays put', () => {
  const p = calendar(); p.props.businessDate = start; p.view(); assert.equal(p.range()[0].toISOString(), iso(start))
  p.props.businessDate = '2027-01-01'; p.view(); assert.equal(p.range()[0].toISOString(), iso(start))
  const link = calendar({ initialDate: start, businessDate: '2024-02-29', rooms: [room] })
  assert.match(link.says(), /Dec 25 – Jan 7, 2027/); assert.equal(link.range()[1].toISOString(), iso('2027-01-08'))
  assert.ok(link.find(n => n.props.title === 'Dec 31, 2026')); assert.ok(link.find(n => n.props.title === 'Jan 1, 2027'))
})

test('pending and failed jumps cannot reuse overlapping stays, room rows or conflicts from a different fortnight', () => {
  const p = calendar({ initialDate: start, loadedStart: iso(start), rooms: [room], reservations: [long, { ...long, id: 'y' }] })
  assert.match(p.says(), /Room 101/); assert.match(p.says(), /2 stays in view/); assert.ok(p.part('Callout'))
  p.move('Next')(); assert.match(p.says(), /Loading calendar/); p.props.loading = true
  assert.doesNotMatch(p.says(), /Room 101|Juniper|stays in view/); assert.equal(p.part('Callout'), undefined)
  p.props.loading = false; p.props.readFailed = true; assert.match(p.says(), /Calendar unavailable/)
  assert.doesNotMatch(p.says(), /Room 101|Juniper|stays in view/)
  p.props.rooms = []; assert.equal(p.part('WorkspaceEmpty'), undefined); p.props.rooms = [room]
  p.props.loadedStart = iso('2027-01-08'); p.props.readFailed = false; p.props.reservations = []
  assert.doesNotMatch(words(p.render()), /Juniper/); assert.match(p.says(), /0 stays in view/); assert.match(p.says(), /Room 101/)
  p.props.loading = true; assert.match(p.says(), /Loading calendar/); assert.doesNotMatch(p.says(), /stays in view/)
  p.props.loading = false; p.props.readFailed = true; assert.match(p.says(), /last loaded/); assert.match(p.says(), /Room 101/)
})

test('only successful reads advance the grid date; retry requests the failed range and late reads are ignored', async () => {
  const calls: any[] = []
  const p = mount('reservations/screens/ReservationsPage.tsx', 'ReservationsPage', {}, {
    getReservationCalendarWorkspace: (start: string, end: string) => new Promise((resolve, reject) => calls.push({ start, end, resolve, reject })),
  })
  const child = () => p.part('ReservationCalendar')
  const settle = () => new Promise(resolve => setImmediate(resolve))
  assert.equal(child().loadedStart, null); calls[0].resolve({ rooms: [room], reservations: [] }); await settle()
  assert.equal(child().loadedStart, calls[0].start)
  child().onViewRangeChange(plus(new Date(calls[0].start), -28), plus(new Date(calls[0].start), -14)); p.view()
  child().onViewRangeChange(new Date('2027-01-08'), new Date('2027-01-22')); p.view()
  calls[2].reject(new Error('')); await settle(); assert.ok(child().readFailed); assert.equal(child().loadedStart, calls[0].start)
  void p.part('WorkspaceError').onRetry(); assert.ok(child().loading); assert.equal(child().readFailed, false)
  assert.deepEqual([calls[3].start, calls[3].end], [iso('2027-01-08'), iso('2027-01-22')])
  calls[3].resolve({ rooms: [], reservations: [] }); await settle(); calls[1].resolve({ rooms: [room], reservations: [] }); await settle()
  assert.equal(child().loadedStart, calls[3].start); assert.deepEqual(child().rooms, []); assert.equal(child().readFailed, false)
})
