import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// The Front Desk stay panel: a reason, evidence, assignee or due time goes only to the key or case it was entered for; after a refusal
// or a lost answer the panel shows the record as it is now; a choice no longer on screen cannot be sent; every failed read can be
// tried again; and the panel is neither left blank by a check-out nor opened again by itself.
// The real panels and queue. Hooks (with effects), the UI kit and the server actions are in memory.
// Run: node --import tsx --test tests/stay-panel.test.ts
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 8))
const offline = () => Promise.reject(new Error('offline'))
const refuse = (message: string) => async () => ({ ok: false, message })

function mount(file: string, name: string, props: any, actions: object = {}) {
  const slots: any[] = []
  let index = 0, changed = false, effects: Array<() => void> = []
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => any, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { const end = slots[i]?.end; const slot: any = slots[i] = { deps }; effects.push(() => { end?.(); slot.end = run() }) } },
  }
  React.default = React; React.__esModule = true
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id))
    return exports
  }
  const ports: Record<string, any> = {
    react: React, '../actions': actions, '@/lib/utils': { cn: () => '' }, 'next/navigation': { useRouter: () => ({}) },
    '@/lib/operationAttempt': { operationAttempt: async () => ({ key: 'k', complete() {} }) }, '@/features/platform/lib/format': new Proxy({}, { get: () => String }),
  }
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
  const row = (text: string) => view().find(node => node.type === 'li' && words(node).includes(text))
  const button = (label: string, inside?: string) => (inside ? all(row(inside)) : view()).find(node => node.type === 'Button' && words(node).trim() === label)?.props
  return {
    props, view, find, row, button, says: () => words(view()[0]), part: (type: string) => find(node => node.type === type), field: (label: string) => find(node => node.props['aria-label'] === label),
    type(label: string, value: string) { this.field(label).onChange({ target: { value } }) },
    async press(label: string, inside?: string) { const props = button(label, inside); assert.ok(props && !props.disabled, `${label} cannot be pressed`); props.onClick(); await settle(); view(); await settle() },
    message: () => find(node => node.type === 'ActionMessage')?.feedback?.text,
  }
}

const item = (id: string, over = {}) => ({ id, bookingId: 'b1', category: 'guest_request', title: id, status: 'open', priority: 'normal', ...over })
/** Service cases; `cases` is what each read returns, `saves` holds what was sent. */
async function services(cases: any[], props: object = { bookingId: 'b1' }, answer: () => Promise<any> = async () => ({ ok: true, data: {} })) {
  const store = { cases }, saves: any[] = []
  const desk = mount('stay-service/components/StayServiceDesk.tsx', 'StayServiceDesk', props, { getStayServices: async () => store.cases.map(entry => ({ ...entry })), saveStayService: (input: any) => { saves.push(input); return answer() } })
  await settle()
  return { ...desk, store, saves, async submit() { desk.part('form').onSubmit({ preventDefault() {} }); await settle(); desk.view(); await settle() } }
}

test('service cases: evidence goes only to the case being resolved and is cleared once used', async () => {
  const desk = await services([item('Towels'), item('Cot'), item('Lamp', { status: 'resolved', resolution: 'Bulb changed' })])
  desk.type('Service resolution evidence', 'Two towels delivered')
  await desk.press('Close', 'Lamp')
  assert.equal('resolution' in desk.saves[0], false); assert.equal(desk.field('Service resolution evidence').value, 'Two towels delivered')
  await desk.press('Resolve', 'Towels')
  assert.equal(desk.saves[1].resolution, 'Two towels delivered')
  assert.deepEqual([desk.field('Service resolution evidence').value, desk.button('Resolve', 'Cot').disabled], ['', true])
})

test('service cases: a chosen assignee is sent only by Assign or with a new case', async () => {
  const desk = await services([item('Lamp', { assignedToId: 'mia' })], { rooms: [{ id: 'r1', roomNumber: '101' }], staff: [{ id: 'mia', name: 'Mia' }, { id: 'noah', name: 'Noah' }] })
  desk.type('Service staff assignee', 'noah')
  await desk.press('Start', 'Lamp'); await desk.press('Assign', 'Lamp')
  assert.deepEqual(desk.saves.map(save => [save.status, save.assignedToId]), [['in_progress', undefined], ['assigned', 'noah']])
  desk.type('Service room', 'r1'); desk.type('Service title', 'Rug'); await desk.submit()
  assert.deepEqual([desk.saves[2].assignedToId, desk.saves[2].roomId], ['noah', 'r1'])
})

test('service cases: the next new case starts without the last one\'s time, category, room or assignee; a refused one is kept', async () => {
  let ok = false
  const desk = await services([], { rooms: [{ id: 'r1', roomNumber: '101' }], staff: [{ id: 'mia', name: 'Mia' }] }, async () => ok ? { ok: true, data: {} } : { ok: false, message: 'Choose a later time.' })
  const labels = ['Service room', 'Service category', 'Service title', 'Service due time', 'Service staff assignee'], typed = ['r1', 'wake_up', 'Wake 7am', '2036-01-01T07:00', 'mia']
  labels.forEach((label, i) => desk.type(label, typed[i]))
  await desk.submit()
  assert.deepEqual([labels.map(label => desk.field(label).value), desk.message()], [typed, 'Choose a later time.'])
  ok = true; await desk.submit()
  assert.deepEqual(labels.map(label => desk.field(label).value), ['', 'guest_request', '', '', ''])
})

test('service cases: after a refusal or a lost answer the cases are read again and the reason stays', async () => {
  for (const [answer, reason] of [[refuse('Case changed.'), 'Case changed.'], [offline, 'offline']] as const) {
    const desk = await services([item('Towels')], undefined, answer)
    desk.store.cases = [item('Towels', { status: 'in_progress' })]
    await desk.press('Start', 'Towels')
    assert.deepEqual([desk.button('Start', 'Towels'), desk.message()], [undefined, reason])
  }
})

test('service cases: an assignee whose name is not known here is not shown as an internal ID', async () => {
  const staff = [{ id: 'mia', name: 'Mia' }], cases = [item('Lamp', { assignedToId: 'mia' })]
  const front = await services(cases); assert.match(words(front.row('Lamp')), /Assigned/); assert.doesNotMatch(words(front.row('Lamp')), /mia/)
  assert.match(words((await services(cases, { rooms: [], staff })).row('Lamp')), /Assigned to Mia/)
})

const STAY = { bookingId: 'b1', checkInDate: '2026-12-25', checkOutDate: '2026-12-27' }
const people = (...names: string[]) => names.map(id => ({ id, name: id })), keys = (...tags: string[]) => tags.map(reference => ({ reference, occupantId: 'Ana' }))
async function stay(register: any, over: object = {}) {
  const store = { register }, sent: any[] = []
  const desk = mount('reservations/components/InHouseStayControls.tsx', 'InHouseStayControls', { ...STAY }, { getStayRegisterAction: async () => store.register, updateStayRegisterAction: async (input: any) => { sent.push(input); return { ok: true, data: store.register } }, ...over })
  await settle()
  return { ...desk, store, sent }
}

test('keys: the reason for a lost key is not carried to the next key, and a refused one is kept', async () => {
  const desk = await stay({ occupants: people('Ana'), keys: keys('T1', 'T2') })
  desk.type('Lost key reason', 'Dropped in pool'); await desk.press('Lost / rekey', 'T1')
  assert.deepEqual([desk.sent[0].keyReference, desk.sent[0].name, desk.field('Lost key reason').value, desk.button('Lost / rekey', 'T2').disabled], ['T1', 'Dropped in pool', '', true])
  const refused = await stay({ occupants: people('Ana'), keys: keys('T1') }, { updateStayRegisterAction: refuse('No.') })
  refused.type('Lost key reason', 'Lost'); await refused.press('Lost / rekey', 'T1')
  assert.equal(refused.field('Lost key reason').value, 'Lost')
})

test('keys: a holder who has left is no longer chosen, so a key cannot be issued to them', async () => {
  const desk = await stay({ occupants: people('Ana', 'Kid'), keys: [] })
  desk.type('Key holder', 'Kid'); desk.type('Manual key reference', 'T3')
  assert.equal(desk.button('Issue').disabled, false)
  desk.store.register = { occupants: [people('Ana')[0], { id: 'Kid', name: 'Kid', departedAt: 'x' }], keys: [] }
  await desk.press('Record departure', 'Kid')
  assert.deepEqual([desk.field('Key holder').value, desk.button('Issue').disabled], ['', true])
  desk.type('Key holder', 'Ana'); await desk.press('Issue')
  assert.equal(desk.sent[1].occupantId, 'Ana')
})

test('keys: after a refusal or a lost answer the register is read again; if that fails too, what was shown stays', async () => {
  for (const answer of [refuse('Not outstanding.'), offline]) {
    const desk = await stay({ occupants: people('Ana'), keys: keys('T1') }, { updateStayRegisterAction: answer })
    desk.store.register = { occupants: people('Ana'), keys: [] }
    await desk.press('Record return', 'T1')
    assert.equal(desk.button('Record return'), undefined); assert.ok(desk.message())
  }
  const reads = [async () => ({ occupants: people('Ana'), keys: keys('T1') }), offline]
  const desk = await stay(null, { getStayRegisterAction: () => reads.shift()!(), updateStayRegisterAction: refuse('Not outstanding.') })
  await desk.press('Record return', 'T1')
  assert.ok(desk.button('Record return', 'T1')); assert.equal(desk.message(), 'Not outstanding.')
})

const suite = (roomNumber: string) => ({ roomTypes: [{ id: 'suite', name: 'Suite', ratePlans: [{ id: 'flex', name: 'Flex' }] }], rooms: [{ id: `r${roomNumber}`, roomNumber, status: 'vacant', roomType: { id: 'suite' } }] })
const MOVE = 'Reprice remaining nights and move guest', upgrades = ['Upgrade room type', 'Upgrade rate plan', 'Upgrade physical room']
test('upgrade: failed choices can be loaded again; a saved departure reads them again and drops what was chosen', async () => {
  const reads = [offline, async () => suite('901'), async () => suite('902'), async () => suite('903')], asked: string[] = []
  const desk = await stay({ occupants: [], keys: [] }, { getInHouseUpgradeOptions: (_from: string, to: string) => { asked.push(to); return reads.shift()!() }, amendReservationStayAction: async () => ({ ok: true, data: { checkOutDate: '2026-12-28', totalAmount: 1 } }) })
  desk.props.onSaved = () => { desk.props.checkOutDate = '2026-12-28' }
  assert.equal(asked.length, 0)
  desk.part('Disclosure').onOpen(); desk.view(); await settle()
  assert.deepEqual([desk.part('WorkspaceError').title, words(desk.field('Upgrade room type').children)], ['Upgrade choices could not be loaded', 'Not loaded'])
  desk.part('WorkspaceError').onRetry(); desk.view(); await settle()
  const choose = (id: string) => upgrades.forEach((label, i) => desk.type(label, ['suite', 'flex', id][i]))
  choose('r901'); assert.deepEqual([desk.button(MOVE).disabled, desk.part('WorkspaceError')], [false, undefined])
  desk.type('New departure date', '2026-12-28'); await desk.press('Reprice remaining stay')
  assert.deepEqual([upgrades.map(label => desk.field(label).value), desk.button(MOVE).disabled, asked.at(-1)], [['', '', ''], true, '2026-12-28'])
})

test('upgrade: choices for earlier dates that arrive last are ignored', async () => {
  let first!: (value: any) => void
  const reads = [() => new Promise(resolve => { first = resolve }), async () => suite('902')]
  const desk = await stay({ occupants: [], keys: [] }, { getInHouseUpgradeOptions: () => reads.shift()!() })
  desk.part('Disclosure').onOpen(); desk.view(); desk.props.checkOutDate = '2026-12-29'; desk.view(); await settle()
  first(suite('901')); await settle(); desk.type('Upgrade room type', 'suite')
  assert.match(words(desk.field('Upgrade physical room').children), /902/); assert.doesNotMatch(words(desk.field('Upgrade physical room').children), /901/)
})

test('relocation: after a refusal the record can be read again; what was typed stays and the rest is current', async () => {
  const record = (revision: number, over = {}) => ({ revision, status: 'requested', propertyName: 'Harbor', contact: 'Jo', confirmation: '', costMinor: 5000, guestAgreement: '', followUp: '', costEvidence: '', ...over })
  const reads = [async () => record(1), offline, async () => record(2, { status: 'arranged', contact: 'Sam' })], sent: any[] = []
  const panel = mount('relocations/components/RelocationPanel.tsx', 'default', { bookingId: 'b1' }, { getRelocation: () => reads.shift()!(), updateRelocation: async (input: any) => { sent.push(input); return input.expectedRevision === 2 ? { ok: true, data: record(3, { status: 'transferred' }) } : { ok: false, message: 'Relocation changed.' } } })
  await settle(); assert.equal(panel.button('Reload relocation'), undefined)
  panel.type('Guest arrival and follow-up evidence', 'Called'); await panel.press('Record as arranged')
  assert.equal(panel.message(), 'Relocation changed.')
  await panel.press('Reload relocation'); assert.equal(panel.message(), 'offline')
  await panel.press('Reload relocation')
  assert.deepEqual(['Receiving property contact', 'Guest arrival and follow-up evidence', 'Relocation cost USD'].map(label => panel.field(label).value), ['Sam', 'Called', '50.00'])
  await panel.press('Record as transferred')
  assert.deepEqual([sent[1].expectedRevision, sent[1].contact, sent[1].followUp, panel.button('Reload relocation')], [2, 'Sam', 'Called', undefined])
})

test('loyalty: a failed read can be tried again', async () => {
  const reads = [offline, async () => ({ enabled: true, balance: 120, canRedeem: false, policy: null, entries: [] })]
  const panel = mount('loyalty/components/LoyaltyStayPanel.tsx', 'LoyaltyStayPanel', { bookingId: 'b1' }, { getLoyaltyAccount: () => reads.shift()!() })
  await settle(); assert.deepEqual([panel.part('WorkspaceError').title, panel.part('WorkspaceError').message], ['Loyalty account could not be loaded', 'offline'])
  panel.part('WorkspaceError').onRetry(); await settle()
  assert.equal(panel.part('WorkspaceError'), undefined); assert.match(panel.says(), /120/)
})

test('front desk: a check-out does not leave the open panel blank; a guest who leaves the board does not reopen it', () => {
  const guest = (id: string, status = 'checked_in') => ({ id, confirmationNumber: id, guestName: id, checkInDate: '2026-12-24', checkOutDate: '2026-12-27', status, roomNumber: '101' })
  const desk = mount('reservations/components/FrontDesk.tsx', 'FrontDesk', { reservations: [guest('Ana'), guest('Ben')], businessDate: '2026-12-25' })
  desk.part('FilterTabs').onChange('in_house')
  const manage = (id: string) => desk.view().find(node => node.props.onOpenWorkspace && node.props.reservation.id === id)!.props.onOpenWorkspace(), tab = () => desk.part('WorkspaceTabs')?.value
  manage('Ana'); assert.equal(tab(), 'overview')
  for (const name of ['stay', 'loyalty']) { desk.part('WorkspaceTabs').onValueChange(name); assert.equal(tab(), name) }
  desk.props.reservations = [guest('Ana', 'checked_out'), guest('Ben')]; assert.equal(tab(), 'overview')
  desk.part('WorkspaceTabs').onValueChange('services'); assert.equal(tab(), 'services')
  desk.props.reservations = [guest('Ben')]; assert.equal(tab(), undefined)
  desk.props.reservations = [guest('Ana'), guest('Ben')]; assert.equal(tab(), undefined)
  manage('Ben'); assert.equal(tab(), 'overview')
})
