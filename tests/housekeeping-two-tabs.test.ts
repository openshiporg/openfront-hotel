import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch open in two tabs of one browser: they share the updates saved on this device. Neither tab may erase what the
// other saved, bring back or send what the other discarded, or drop a mark that an update may already be applied. Nothing is
// sent before it is recorded as being sent, and a list that is cleared, damaged or blocked is never rebuilt from memory.
// Two mounted copies of the real HousekeepingDispatch over one storage area. As in a browser, a tab hears only about the
// other's writes, and only when `hear` delivers them.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-two-tabs.test.ts
const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
const compile = (file: string, ports: Record<string, unknown>, globals: Record<string, unknown> = {}): any => {
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports = {}
  Function('exports', 'require', ...Object.keys(globals), outputText)(exports, (id: string) => {
    if (id === 'react/jsx-runtime') return nodeRequire(id)
    assert.ok(id in ports, `Unexpected import ${id}`)
    return ports[id]
  }, ...Object.values(globals))
  return exports
}
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.action), ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

const KEY = 'hotel-housekeeping-commands-v1'
type Person = { id: string; name?: string }
const ana = { id: 'ana', name: 'Ana' }, ben = { id: 'ben', name: 'Ben' }, cy = { id: 'cy', name: 'Cy' }
const room = (assignedTo: Person | null, revision = 1, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: id === 'task-1' ? '101' : '102' }, assignedTo,
})

type Device = ReturnType<typeof browser>
/** One browser's storage. `answers` are the server's replies, by task and in turn. */
function browser(queued: any = null) {
  return {
    data: new Map<string, string>(queued === null ? [] : [[KEY, typeof queued === 'string' ? queued : JSON.stringify(queued)]]),
    tabs: [] as Array<{ news: boolean; hear: () => void }>, sent: [] as any[], answers: {} as Record<string, any[]>,
    stored() { return JSON.parse(this.data.get(KEY) ?? 'null') },
    /** Delivers the storage events waiting for each tab. */
    hear() { for (const tab of this.tabs) if (tab.news) { tab.news = false; tab.hear() } },
  }
}
async function open(browser: Device, first: any[] = both()) {
  let tasks = first, refreshes = 0, index = 0, changed = false
  /** `whenSending`: something that happens to this tab or its storage once an update is on its way. */
  const device = { full: false, blocked: false, whenSending: () => {}, afterWrite: null as null | (() => void) }, loaded = [ana, ben, cy], { sent } = browser
  const slots: any[] = [], listeners = new Set<(event: any) => void>()
  /** Delivers one storage event; a null key is how a browser reports that everything was cleared. */
  const me = { news: false, hear: (key: string | null = KEY) => { listeners.forEach(run => run({ key })); view() } }
  browser.tabs.push(me)
  let effects: Array<() => unknown> = []
  const React = {
    useState: (initial: unknown) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (value: any) => { const next = typeof value === 'function' ? value(slot.value) : value; if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useEffect: (run: () => unknown, deps: unknown[]) => {
      const i = index++
      if (!slots[i] || deps.some((value, n) => !Object.is(value, slots[i].deps[n]))) { slots[i] = { deps }; effects.push(run) }
    },
  }
  const { HousekeepingDispatch } = compile('features/platform/housekeeping/components/HousekeepingDispatch.tsx', {
    react: { __esModule: true, default: React },
    'lucide-react': { CloudUpload: 'i', ListPlus: 'i', RefreshCw: 'i', Trash2: 'i' },
    '@/components/ui/button': { Button: 'button' },
    '@/features/platform/components/Form': { ActionMessage: 'p', CheckboxField: 'input', Field: 'label', FieldInput: 'input', FormGrid: 'div', FormNote: 'p', NativeSelect: 'select' },
    '@/features/platform/components/StatusPill': { StatusPill: 'i' },
    '@/features/platform/components/Surface': { Callout: 'div' },
    '@/features/platform/lib/format': { humanize: (value: string) => value },
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push([...args, browser.data.get(KEY)]); device.whenSending(); const answer = await browser.answers[args[0] as string]?.shift(); if (answer instanceof Error) throw answer; return answer ?? { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, {
    localStorage: {
      getItem: (key: string) => { if (device.blocked) throw new Error('SecurityError'); return browser.data.get(key) ?? null },
      setItem: (key: string, value: string) => {
        if (device.full || device.blocked) throw new Error('QuotaExceededError')
        if (browser.data.get(key) === value) return
        browser.data.set(key, value)
        const then = device.afterWrite; device.afterWrite = null; then?.()
        for (const tab of browser.tabs) if (tab !== me) tab.news = true
      },
      removeItem: (key: string) => { if (device.full || device.blocked) throw new Error('SecurityError'); browser.data.delete(key); for (const tab of browser.tabs) if (tab !== me) tab.news = true },
    },
    window: { addEventListener: (type: string, run: any) => { if (type === 'storage') listeners.add(run) }, removeEventListener: (_: string, run: any) => listeners.delete(run) },
  })
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff: [], onRefresh() { refreshes++ } })
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  const field = (id: string) => all(view()).find(node => node.props.id === id)
  const change = (id: string, value: string) => { field(id).props.onChange({ target: { value } }); view() }
  const save = async (id: string, person: string) => { change('dispatch-task', id); change('dispatch-staff', person); await button(SAVE).props.onClick(); view() }
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    refreshes: () => refreshes,
    inspect: () => { all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.onChange(true); view() },
    inspected: () => all(view()).find(node => node.type === 'input' && 'checked' in node.props).props.checked,
    hear: me.hear, save, device,
    choose: (id: string) => change('dispatch-task', id), assign: (id: string) => change('dispatch-staff', id), note: (value: string) => change('dispatch-notes', value),
    refresh: (next: any[]) => { tasks = next; view() },
    /** What the task picker shows: a browser select whose value has no option shows its first one. */
    task: () => {
      const picker = field('dispatch-task'), options = all(picker).filter(node => node.type === 'option')
      return text(options.find(option => option.props.value === picker.props.value) ?? options[0])
    },
    assignee: () => field('dispatch-staff').props.value, notes: () => field('dispatch-notes').props.value,
    /** Each saved update: its room and assignee, its marks, and what its row says about a refusal. */
    rows: () => all(view()).filter(node => node.type === 'li' && all(node).some(part => part.type === 'button')).map(row => {
      const nodes = all(row), marks = nodes.map(node => node.props.label).filter(Boolean)
      const name = nodes.find(node => node.type === 'button').props['aria-label']
      for (const mark of marks) assert.ok(name.toLowerCase().includes(` · ${mark.toLowerCase()}`), `${name} says ${mark}`)
      return { is: `${name.match(/Room (\d+|[^·(]*)/)![1]} ${name.match(/Assign to (\w+)/)?.[1]}`, marks, says: text(nodes.filter(node => /basis-full/.test(node.props.className ?? ''))) }
    }),
    discard: async (index: number) => { await all(all(view()).filter(node => node.type === 'li' && all(node).some(part => part.type === 'button'))[index]).find(node => node.type === 'button').props.onClick(); view() },
    callout: () => { const node = all(view()).find(item => /saved on this device/.test(item.props.title ?? '')); return node && `${node.props.title}. ${text(node.props.children)}` },
    /** The box about a list that cannot be used, and the one naming updates that are no longer saved. */
    problem: () => all(view()).find(node => /have been cleared|cannot be read/.test(node.props.title ?? ''))?.props.title,
    gone: () => { const box = all(view()).find(node => /shown here before/.test(node.props.title ?? '')); return box ? all(box.props.children).filter(node => node.type === 'li').map(text) : [] },
    offers: (label: RegExp) => Boolean(button(label)),
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const lost = new TypeError('Failed to fetch')
const conflict = 'Task assignment or notes changed; refresh and resolve the offline update conflict.'
const no = (message: string) => ({ ok: false, message })
const both = () => [room(null), room(null, 1, 'task-2')]
const UNSURE = 'May already be applied', REFUSED = 'Refused when last sent'
const later = () => { let answer = (_: any) => {}; const reply = new Promise(resolve => { answer = resolve }); return { reply, answer } }
const update = (taskId: string, person: string, key: string, more = {}) => ({ taskId, status: 'pending', ...more, options: { assignedToId: person, notes: '', idempotencyKey: key, expectedStatus: 'pending', expectedUpdatedAt: room(null).updatedAt } })
const one = update('task-1', 'ana', 'one'), two = update('task-2', 'ben', 'two')
/** What is on the device, in order: key, or room and person for one saved in the test, with `?` when its outcome is unknown. */
const kept = (device: Device) => (device.stored() ?? []).map((item: any) => `${item.options.idempotencyKey.length > 9 ? `${item.taskId} ${item.options.assignedToId}` : item.options.idempotencyKey}${item.unconfirmed ? '?' : ''}`)
const seen = (tab: any) => tab.rows().map((row: any) => [row.is, ...row.marks].join(', '))
const keys = (device: Device) => device.sent.map(([, , options, bytes]) => {
  // Whatever else happens, an update is on record as being sent before it is.
  const record = JSON.parse(bytes).find((item: any) => item.options.idempotencyKey === options.idempotencyKey)
  assert.equal(record?.unconfirmed, true)
  return options.idempotencyKey
})
async function tabs(queued: any = null) { const device = browser(queued); return { device, a: await open(device), b: await open(device) } }

test('updates saved in both tabs are all kept, in the order saved, whether or not either has heard of the other', async () => {
  for (const heard of [true, false]) {
    const { device, a, b } = await tabs()
    await a.save('task-1', 'ana'); if (heard) device.hear()
    await b.save('task-2', 'ben'); if (heard) device.hear()
    await a.save('task-1', 'cy')
    assert.deepEqual(kept(device), ['task-1 ana', 'task-2 ben', 'task-1 cy'])
    device.hear()
    for (const tab of [a, b]) assert.deepEqual(seen(tab), ['101 Ana', '102 Ben', '101 Cy'])
  }
})

test('what is stored keeps its format, and other updates are written back exactly as they were', async () => {
  const { device, b } = await tabs([one, { ...two, unconfirmed: true }])
  await b.save('task-1', 'cy')
  const [first, second, added] = device.stored()
  assert.deepEqual([first, second], [one, { ...two, unconfirmed: true }])
  assert.deepEqual([Object.keys(added).sort(), Object.keys(added.options).sort()], [['options', 'status', 'taskId'], ['assignedToId', 'expectedStatus', 'expectedUpdatedAt', 'idempotencyKey', 'notes']])
})

test('an update discarded in one tab is not brought back or sent by the other, which says so', async () => {
  const { device, a, b } = await tabs([one, two])
  await a.discard(0)
  assert.deepEqual(seen(b), ['101 Ana', '102 Ben'])
  await b.press(SEND)
  assert.deepEqual([keys(device), kept(device), b.rows()], [['two'], [], []])
  assert.equal(b.message(), '1 update was sent. 1 was not sent because it is no longer saved on this device. Another tab may have sent or discarded it.')
  const again = await tabs([one])
  await again.a.discard(0)
  await again.b.save('task-2', 'ben')
  assert.deepEqual(kept(again.device), ['task-2 ben'])
})

test('a tab that lists only updates already dealt with elsewhere sends nothing, claims nothing, and refreshes', async () => {
  const { device, a, b } = await tabs([one, two])
  await a.press(SEND)
  assert.equal(a.message(), 'All saved updates were sent.')
  await b.press(SEND)
  assert.deepEqual([keys(device), b.rows(), b.refreshes()], [['one', 'two'], [], 1])
  assert.equal(b.message(), '0 updates were sent. 2 were not sent because they are no longer saved on this device. Another tab may have sent or discarded them.')
})

test('an update saved elsewhere during a send is kept, not sent, and not covered by "all were sent"', async () => {
  const { device, a, b } = await tabs([one]), slow = later()
  device.answers['task-1'] = [slow.reply]
  const sending = a.press(SEND)
  await b.save('task-2', 'ben')
  assert.deepEqual(kept(device), ['one?', 'task-2 ben'])
  slow.answer({ ok: true, data: {} }); await sending
  assert.deepEqual([kept(device), keys(device), seen(a)], [['task-2 ben'], ['one'], ['102 Ben']])
  assert.equal(a.message(), '1 update was sent. 1 saved in another tab is still on this device.')
})

test('an update discarded elsewhere during a send is not sent when its turn comes', async () => {
  const { device, a, b } = await tabs([one, two]), slow = later()
  device.answers['task-1'] = [slow.reply]
  const sending = a.press(SEND)
  await b.discard(1)
  slow.answer({ ok: true, data: {} }); await sending
  assert.deepEqual([keys(device), kept(device)], [['one'], []])
  assert.match(a.message(), /^1 update was sent\. 1 was not sent because it is no longer saved/)
})

test('a refusal partway keeps the refused update, its mark and what another tab saved meanwhile', async () => {
  const { device, a, b } = await tabs([one, two]), slow = later()
  device.answers['task-1'] = [slow.reply]; device.answers['task-2'] = [no(conflict)]
  const sending = a.press(SEND)
  await b.save('task-1', 'cy')
  slow.answer({ ok: true, data: {} }); await sending
  assert.deepEqual([kept(device), seen(a), a.refreshes()], [['two', 'task-1 cy'], [`102 Ben, ${REFUSED}`, '101 Cy'], 1])
  assert.match(a.message(), /1 earlier update was sent\. .*Sending stopped at Room 102 · deep_clean\. 1 later update has not been tried/)
  device.hear()
  assert.deepEqual(seen(b), ['102 Ben', '101 Cy'])
})

test('an unknown outcome stays marked through the other tab\'s saves, and is sent again with the same key', async () => {
  const { device, a, b } = await tabs([one])
  device.answers['task-1'] = [lost]
  await a.press(SEND)
  await b.save('task-2', 'ben')
  assert.deepEqual(kept(device), ['one?', 'task-2 ben'])
  device.hear()
  for (const tab of [a, b]) assert.deepEqual(seen(tab), [`101 Ana, ${UNSURE}`, '102 Ben'])
  await b.press(SEND)
  assert.deepEqual([keys(device).slice(0, 2), kept(device)], [['one', 'one'], []])
})

test('a stated refusal does not unmark an update whose earlier outcome is unknown in the other tab', async () => {
  const { device, a, b } = await tabs([one])
  device.answers['task-1'] = [lost, no(conflict)]
  await a.press(SEND)
  await b.press(SEND)
  assert.deepEqual([kept(device), keys(device)], [['one?'], ['one', 'one']])
  assert.deepEqual(b.rows()[0].marks.sort(), [UNSURE, REFUSED].sort())
})

test('when both tabs send the same update, no order of replies clears the other attempt\'s unknown outcome', async () => {
  for (const order of ['ab', 'ba']) for (const [first, second] of [[lost, no(conflict)], [no(conflict), lost], [no(conflict), no(conflict)]]) {
    const { device, a, b } = await tabs([one]), forA = later(), forB = later()
    const fails = (reply: Promise<any>) => reply.then(value => { if (value instanceof Error) throw value; return value })
    device.answers['task-1'] = [fails(forA.reply), fails(forB.reply)]
    const sending = [a.press(SEND), b.press(SEND)]
    const [x, y] = order === 'ab' ? [forA, forB] : [forB, forA]
    x.answer(first); await sending[order === 'ab' ? 0 : 1]
    y.answer(second); await Promise.all(sending)
    assert.deepEqual([kept(device), keys(device)], [['one?'], ['one', 'one']])
  }
  const { device, a, b } = await tabs([one]), slow = later()
  device.answers['task-1'] = [slow.reply]
  const sending = a.press(SEND)
  await b.press(SEND)
  slow.answer(no(conflict)); await sending
  assert.deepEqual(kept(device), [])
})

test('a refusal with no other attempt still clears the mark it set', async () => {
  const { device, a } = await tabs([one])
  device.answers['task-1'] = [no(conflict), no(conflict)]
  for (let time = 0; time < 2; time++) { await a.press(SEND); assert.deepEqual([kept(device), a.rows()[0].marks], [['one'], [REFUSED]]) }
})

test('bound: discarding an update that is already on its way cannot stop it, and its result is still told', async () => {
  for (const [answer, message] of [[{ ok: true, data: {} }, /^All saved updates were sent/], [no(conflict), /which is no longer saved here/], [lost, /may already have been applied.*no longer saved on this device/]] as const) {
    const { device, a, b } = await tabs([one]), slow = later()
    device.answers['task-1'] = [slow.reply.then(value => { if (value instanceof Error) throw value; return value })]
    const sending = a.press(SEND)
    await b.discard(0)
    slow.answer(answer); await sending
    assert.deepEqual([kept(device), a.rows(), keys(device)], [[], [], ['one']])
    assert.match(a.message(), message)
  }
})

test('the same edit made in both tabs is saved once; a different one is saved as well', async () => {
  const { device, a, b } = await tabs()
  await a.save('task-1', 'ana')
  await b.save('task-1', 'ana')
  assert.deepEqual([kept(device), seen(b)], [['task-1 ana'], ['101 Ana']])
  assert.match(b.message(), /already saved on this device/)
  await b.save('task-1', 'cy')
  await a.save('task-1', 'ana')
  assert.deepEqual(kept(device), ['task-1 ana', 'task-1 cy', 'task-1 ana'])
})

const damaged = ['{broken', '{}', '[null]', '"text"', JSON.stringify([{ ...one, taskId: undefined }]), JSON.stringify([{ ...one, status: '' }]), JSON.stringify([{ ...one, options: { ...one.options, notes: { bad: true } } }]), JSON.stringify([{ ...one, unconfirmed: 'no' }]), JSON.stringify([one, one])]

test('damaged storage is left byte for byte: nothing is saved, sent or discarded, and the last rows are for reference only', async () => {
  for (const bytes of damaged) {
    const { device, a, b } = await tabs([one])
    device.data.set(KEY, bytes)
    a.hear()
    assert.deepEqual([a.problem(), seen(a)], ['Updates on this device cannot be read', ['101 Ana']], bytes)
    for (const tab of [a, b]) {
      await tab.press(SEND); assert.match(tab.message(), /was not sent\. The updates saved on this device cannot be read/)
      await tab.save('task-2', 'ben'); assert.match(tab.message(), /^Not saved\. .*Your entries are still here/)
      await tab.discard(0); assert.match(tab.message(), /^Not discarded\./)
    }
    assert.deepEqual([device.data.get(KEY), device.sent], [bytes, []], bytes)
    const opened = await open(device)
    assert.match(opened.message(), /could not be read/); assert.deepEqual(opened.rows(), [])
  }
})

test('a damaged list can be read again once it is whole, or cleared by hand, naming what was lost', async () => {
  const { device, a } = await tabs([one, two])
  device.data.set(KEY, '{broken'); a.hear()
  await a.press(/^Read again$/)
  assert.match(a.message(), /cannot be read\. Nothing was changed/)
  device.data.set(KEY, JSON.stringify([two]))
  await a.press(/^Clear unreadable updates$/)
  assert.deepEqual([kept(device), a.problem(), seen(a)], [['two'], undefined, ['102 Ben']])
  assert.match(a.gone().join(), /^Room 101 · deep_clean · pending · Assign to Ana$/)
  await a.press(/^Dismiss$/)
  assert.deepEqual(a.gone(), [])
  device.data.set(KEY, '{broken'); a.hear()
  await a.press(/^Clear unreadable updates$/)
  assert.deepEqual([device.data.has(KEY), a.problem(), seen(a)], [false, 'Updates on this device have been cleared', ['102 Ben']])
  assert.equal(a.offers(/^Clear unreadable updates$/), false)
  await a.save('task-1', 'cy')
  assert.deepEqual([kept(device), seen(a), a.gone()], [['task-1 cy'], ['101 Cy'], ['Room 102 · deep_clean · pending · Assign to Ben']])
})

test('a cleared list is not rebuilt or sent from memory; its rows can be removed or entered again', async () => {
  const { device, a, b } = await tabs([one, { ...two, unconfirmed: true }])
  device.data.delete(KEY)
  a.hear('something else'); assert.equal(a.problem(), undefined)
  a.hear(null); assert.equal(a.problem(), 'Updates on this device have been cleared')
  for (const tab of [a, b]) { await tab.press(SEND); assert.match(tab.message(), /was not sent\. The updates saved on this device have been cleared/) }
  assert.deepEqual([device.data.has(KEY), device.sent], [false, []])
  await a.discard(0); await a.discard(0)
  assert.deepEqual([a.rows(), a.problem(), device.data.has(KEY)], [[], undefined, false])
  await b.save('task-1', 'cy')
  assert.deepEqual([kept(device), seen(b)], [['task-1 cy'], ['101 Cy']])
  assert.deepEqual(b.gone(), ['Room 101 · deep_clean · pending · Assign to Ana', 'Room 102 · deep_clean · pending · Assign to Ben · may already be applied'])
})

test('a late reply never writes back an update that was discarded, cleared or damaged meanwhile', async () => {
  for (const answer of [lost, no('The request could not be completed.'), no(conflict), { ok: true, data: {} }]) for (const bytes of ['[]', null, ...damaged]) {
    const { device, a, b } = await tabs([one]), slow = later()
    device.answers['task-1'] = [slow.reply.then(value => { if (value instanceof Error) throw value; return value })]
    const sending = a.press(SEND)
    device.hear(); await b.discard(0)
    if (bytes === null) device.data.delete(KEY); else device.data.set(KEY, bytes)
    slow.answer(answer); await sending
    assert.equal(device.data.get(KEY) ?? null, bytes)
    assert.deepEqual(keys(device), ['one'])
    assert.notEqual(a.message(), '')
  }
})

test('a tab that loses access to storage mid-send writes nothing, stops there, and keeps the other tab\'s work', async () => {
  for (const answer of [lost, no('The request could not be completed.'), no(conflict), { ok: true, data: {} }]) {
    const { device, a, b } = await tabs([one, two]), slow = later()
    device.answers['task-1'] = [slow.reply.then(value => { if (value instanceof Error) throw value; return value })]
    const sending = a.press(SEND)
    device.hear(); await b.save('task-1', 'cy')
    a.device.blocked = true
    slow.answer(answer); await sending
    assert.deepEqual([kept(device), keys(device)], [['one?', 'two', 'task-1 cy'], ['one']])
    assert.equal(a.problem(), 'Updates on this device cannot be read')
    a.device.blocked = false
    await a.press(/^Read again$/)
    assert.deepEqual([a.problem(), seen(a), a.gone()], [undefined, [`101 Ana, ${UNSURE}`, '102 Ben', '101 Cy'], []])
  }
})

test('nothing is sent unless the device recorded it first', async () => {
  for (const fault of ['full', 'blocked'] as const) {
    const { device, a, b } = await tabs([one])
    b.device[fault] = true
    await b.press(SEND)
    assert.match(b.message(), /^Room 101 · deep_clean was not sent\./)
    await b.save('task-2', 'ben'); assert.match(b.message(), /^Not saved\./)
    await b.discard(0); assert.match(b.message(), /^Not discarded\./)
    assert.deepEqual([device.sent, kept(device), seen(b)], [[], ['one'], ['101 Ana']])
    b.device[fault] = false
    await b.press(SEND)
    assert.deepEqual([keys(device), kept(device), b.message()], [['one'], [], 'All saved updates were sent.'])
  }
})

test('an update already marked by an earlier send is not sent either when this send cannot be recorded', async () => {
  const { device, a } = await tabs([{ ...one, unconfirmed: true }])
  a.device.full = true
  await a.press(SEND)
  assert.match(a.message(), /was not sent\. This device could not record/)
  assert.deepEqual([device.sent, kept(device)], [[], ['one?']])
})

test('an accepted update whose copy cannot be removed is marked, and only said to be listed if it is', async () => {
  for (const discarded of [false, true]) {
    const { device, a, b } = await tabs([one, two])
    a.device.whenSending = () => { a.device.full = true; if (discarded) device.data.set(KEY, JSON.stringify([two])) }
    await a.press(SEND)
    assert.deepEqual([kept(device), keys(device)], [discarded ? ['two'] : ['one?', 'two'], ['one']])
    assert[discarded ? 'doesNotMatch' : 'match'](a.message(), /101 · deep_clean was sent, but this device could not remove/)
    if (discarded) assert.match(a.message(), /Room 102 · deep_clean was not sent\..* 1 earlier update was sent/)
  }
})

test('an update changed under the same key is not sent as it was shown, nor removed', async () => {
  const { device, a } = await tabs([one])
  device.data.set(KEY, JSON.stringify([update('task-1', 'cy', 'one')]))
  await a.press(SEND)
  assert.match(a.message(), /not the one that was shown here/)
  assert.deepEqual([device.sent, kept(device), seen(a)], [[], ['one'], ['101 Cy']])
  const later = JSON.stringify([update('task-1', 'ben', 'one')])
  a.device.whenSending = () => { device.data.set(KEY, later) }
  await a.press(SEND)
  assert.deepEqual([device.sent.length, device.data.get(KEY)], [1, later])
})

test('an emptied list is a real change, unlike a missing one, and an unused device is no problem', async () => {
  const { device, a, b } = await tabs([one])
  await a.discard(0); device.hear()
  assert.deepEqual([device.stored(), b.rows(), b.problem(), b.gone()], [[], [], undefined, []])
  const fresh = await open(browser())
  assert.deepEqual([fresh.message(), fresh.problem()], ['', undefined])
})

test('news from the other tab leaves the draft in this one alone', async () => {
  const { device, a, b } = await tabs()
  b.choose('task-1'); b.assign('cy'); b.note('Lamp broken'); b.inspect()
  await a.save('task-2', 'ben'); device.hear()
  assert.deepEqual([b.assignee(), b.notes(), b.inspected(), seen(b)], ['cy', 'Lamp broken', true, ['102 Ben']])
})

// A write that goes through, after which the list cannot be read back: one tab, no other writer.
const unreadable = (device: Device, tab: any, how: 'blocked' | 'damaged') => {
  let bytes: string | undefined
  tab.device.afterWrite = () => { if (how === 'blocked') tab.device.blocked = true; else { bytes = device.data.get(KEY); device.data.set(KEY, '{broken') } }
  return () => { tab.device.blocked = false; if (bytes !== undefined) device.data.set(KEY, bytes) }
}
const NOT_KNOWN = /^It is not known whether this update was saved, because this device could not be read afterwards: Room 101 · deep_clean · pending · Assign to Ana · Towels\. Your entries are still here\. Read again before saving or sending anything\.$/

test('a save that cannot be read back is neither claimed nor denied, keeps the entries, and is settled before a correction', async () => {
  for (const how of ['blocked', 'damaged'] as const) {
    const device = browser(), a = await open(device), restore = unreadable(device, a, how)
    a.choose('task-1'); a.assign('ana'); a.note('Towels')
    await a.press(SAVE)
    assert.match(a.message(), NOT_KNOWN)
    assert.deepEqual([a.assignee(), a.notes()], ['ana', 'Towels'])
    await a.press(SAVE)
    assert.match(a.message(), NOT_KNOWN)
    restore()
    const bytes = device.data.get(KEY)
    a.assign('ben')
    await a.press(SAVE)
    assert.match(a.message(), /^This update is saved on this device after all: Room 101 .*Assign to Ana · Towels\. Nothing else was saved\. .*discard it first/)
    assert.deepEqual([device.data.get(KEY), seen(a), a.assignee(), a.notes()], [bytes, ['101 Ana'], 'ben', 'Towels'])
    await a.discard(0)
    await a.press(SAVE)
    assert.deepEqual([device.stored().map((item: any) => [item.options.assignedToId, item.options.notes]), a.gone()], [[['ben', 'Towels']], []])
    assert.match(a.message(), /^Command saved on this device/)
  }
})

test('reading again, or news from another tab, settles it too, and saving the same thing again adds nothing', async () => {
  for (const settle of ['read', 'news'] as const) {
    const { device, a, b } = await tabs(), restore = unreadable(device, a, 'blocked')
    await a.save('task-1', 'ana')
    if (settle === 'read') { await a.press(/^Read again$/); assert.match(a.message(), /^It is not known/); assert.doesNotMatch(a.message(), /Nothing was changed/) }
    restore()
    if (settle === 'read') await a.press(/^Read again$/); else { await b.save('task-2', 'ben'); device.hear() }
    assert.match(a.message(), /^This update is saved on this device after all/)
    const before = kept(device)
    await a.press(SAVE)
    assert.match(a.message(), /^This update is already saved/)
    assert.deepEqual(kept(device), before)
  }
})

test('if the update turns out not to be there, or not as entered, that is said and it can be saved', async () => {
  for (const found of ['[]', null, 'changed'] as const) {
    const device = browser([two]), a = await open(device), restore = unreadable(device, a, 'blocked')
    await a.save('task-1', 'ana')
    if (found === null) device.data.delete(KEY)
    else device.data.set(KEY, found === 'changed' ? JSON.stringify(device.stored().map((item: any) => item.taskId === 'task-1' ? { ...item, options: { ...item.options, assignedToId: 'cy' } } : item)) : found)
    restore()
    await a.press(/^Read again$/)
    assert.match(a.message(), /^This update is not on this device now as you entered it: Room 101 .*save again if it is still needed/)
    assert.equal(a.assignee(), 'ana')
    await a.press(SAVE)
    assert.match(a.message(), /^Command saved/)
    assert.equal(device.stored().at(-1).options.assignedToId, 'ana')
  }
})

test('nothing is sent while a save is unsettled; Send settles it, and sends only when pressed again', async () => {
  const device = browser([two]), a = await open(device), restore = unreadable(device, a, 'blocked')
  await a.save('task-1', 'ana')
  await a.press(SEND)
  assert.match(a.message(), /^It is not known/)
  restore()
  await a.press(SEND)
  assert.match(a.message(), /^This update is saved on this device after all/)
  assert.equal(device.sent.length, 0)
  await a.press(SEND)
  assert.deepEqual([device.sent.map(([id]) => id), kept(device), a.message()], [['task-2', 'task-1'], [], 'All saved updates were sent.'])
})

test('a note changed while a save is unsettled is still an unsaved draft; an unchanged one is saved', async () => {
  for (const changed of [true, false]) {
    const device = browser(), a = await open(device), restore = unreadable(device, a, 'blocked')
    a.choose('task-1'); a.assign('ana'); a.note('Towels')
    await a.press(SAVE)
    if (changed) a.note('Towels and lamp')
    restore()
    await a.press(/^Read again$/)
    a.refresh([room(null, 2), room(null, 1, 'task-2')])
    assert.equal(a.notes(), changed ? 'Towels and lamp' : '')
  }
})

test('a send whose record cannot be read back does not go out, and its mark is explained, not denied or erased', async () => {
  for (const marked of [false, true]) {
    const device = browser([marked ? { ...one, unconfirmed: true } : one]), a = await open(device), restore = unreadable(device, a, 'blocked')
    await a.press(SEND)
    assert.deepEqual([device.sent, kept(device)], [[], ['one?']])
    restore()
    await a.press(/^Read again$/)
    assert.deepEqual(a.rows()[0].marks, [UNSURE])
    assert.match(a.message(), marked ? /^Room 101 · deep_clean was not sent this time\..* An earlier attempt may already have been applied\.$/
      : /^Room 101 · deep_clean was not sent this time\..* may say "May already be applied" because of this attempt, which did not go out\.$/)
    await a.press(SEND)
    assert.deepEqual([keys(device), kept(device), a.message()], [['one'], [], 'All saved updates were sent.'])
  }
})

test('a refusal whose mark cannot be removed says why the row still shows it', async () => {
  const device = browser([one]), a = await open(device)
  device.answers['task-1'] = [no(conflict)]
  a.device.whenSending = () => { a.device.full = true }
  await a.press(SEND)
  assert.deepEqual(a.rows()[0].marks.sort(), [UNSURE, REFUSED].sort())
  assert.match(a.message(), /may still say "May already be applied" because this device could not remove that mark\. This attempt was refused/)
})

test('an update changed under its key while it was being recorded is not sent', async () => {
  const device = browser([one]), a = await open(device)
  a.device.afterWrite = () => device.data.set(KEY, JSON.stringify([{ ...update('task-1', 'cy', 'one'), unconfirmed: true }]))
  await a.press(SEND)
  assert.match(a.message(), /was not sent this time\. The saved update is no longer the one that was shown here/)
  assert.deepEqual([device.sent, device.stored()[0].options.assignedToId, seen(a)], [[], 'cy', [`101 Cy, ${UNSURE}`]])
})

test('a discard that cannot be read back is neither claimed nor denied until it is', async () => {
  for (const gone of [true, false]) {
    const device = browser([one, two]), a = await open(device), restore = unreadable(device, a, 'blocked')
    await a.discard(0)
    assert.match(a.message(), /^It is not known whether this update was discarded/)
    if (!gone) device.data.set(KEY, JSON.stringify([one, two]))
    restore()
    await a.press(/^Read again$/)
    assert.match(a.message(), gone ? /^This update is no longer on this device: Room 101/ : /^This update was not discarded and is still listed: Room 101/)
    assert.deepEqual([kept(device), a.gone()], [gone ? ['two'] : ['one', 'two'], []])
  }
})

test('an accepted update whose removal cannot be read back is said to be sent, and its copy unknown', async () => {
  const device = browser([one, two]), a = await open(device)
  a.device.whenSending = () => { unreadable(device, a, 'blocked') }
  await a.press(SEND)
  assert.match(a.message(), /^The update for Room 101 · deep_clean was sent, but this device could not be read afterwards, so it is not known whether its saved copy was removed/)
  assert.deepEqual([keys(device), kept(device), a.refreshes()], [['one'], ['two'], 1])
})

// After a result is known, another tab can still change the list. What is said about one saved update must match the rows.
const AFTER_ALL = /saved on this device after all/, DISCARD_FIRST = /discard it first/
async function settled(how: 'read' | 'save' = 'read') {
  const pair = await tabs(), { device, a } = pair, restore = unreadable(device, a, 'blocked')
  await a.save('task-1', 'ana')
  restore()
  if (how === 'read') await a.press(/^Read again$/); else await a.press(SAVE)
  device.hear()
  assert.deepEqual(seen(a), ['101 Ana'])
  assert.match(a.message(), /after all: Room 101 · deep_clean · pending · Assign to Ana\. Nothing else was saved\. .*discard it first/)
  return pair
}

test('once another tab replaces the update, the row is the new one and nothing says to discard the old one', async () => {
  for (const how of ['read', 'save'] as const) {
    const { device, a, b } = await settled(how)
    a.assign('cy'); a.note('Lamp broken')
    await b.discard(0); device.hear()
    assert.deepEqual([seen(a), a.message()], [[], ''])
    await b.save('task-1', 'ben'); device.hear()
    assert.deepEqual([seen(a), a.message()], [['101 Ben'], ''])
    assert.deepEqual([a.assignee(), a.notes(), device.sent.length], ['cy', 'Lamp broken', 0])
  }
})

test('the saved verdict also goes when only one notice arrives, or the update is sent, changed, cleared or unreadable', async () => {
  const changes: Array<[string, (device: Device, a: any, b: any) => unknown, string[]]> = [
    ['replaced, one notice', async (_, __, b) => { await b.discard(0); await b.save('task-1', 'ben') }, ['101 Ben']],
    ['same content, new key', async (_, __, b) => { await b.discard(0); await b.save('task-1', 'ana') }, ['101 Ana']],
    ['sent', (_, __, b) => b.press(SEND), []],
    ['changed under its key', device => device.data.set(KEY, JSON.stringify(device.stored().map((item: any) => ({ ...item, options: { ...item.options, assignedToId: 'cy' } })))), ['101 Cy']],
    ['cleared', device => device.data.delete(KEY), ['101 Ana']],
    ['damaged', device => device.data.set(KEY, '{broken'), ['101 Ana']],
    ['blocked', (_, a) => { a.device.blocked = true }, ['101 Ana']],
  ]
  for (const [name, change, rows] of changes) {
    const { device, a, b } = await settled()
    await change(device, a, b)
    a.hear()
    assert.deepEqual(seen(a), rows, name)
    assert.doesNotMatch(a.message(), AFTER_ALL, name); assert.doesNotMatch(a.message(), DISCARD_FIRST, name)
  }
})

test('while the exact update is still there the verdict stays, but its advice fits what else is known', async () => {
  const other = await settled()
  await other.b.save('task-2', 'ben'); other.device.hear()
  assert.deepEqual(seen(other.a), ['101 Ana', '102 Ben'])
  assert.match(other.a.message(), DISCARD_FIRST)
  const second = await settled()
  await second.b.save('task-1', 'ben'); second.device.hear()
  assert.deepEqual(seen(second.a), ['101 Ana', '101 Ben'])
  assert.match(second.a.message(), /not the only one saved for this task\. Review them/); assert.doesNotMatch(second.a.message(), DISCARD_FIRST)
  const sending = await settled()
  sending.device.answers['task-1'] = [lost]
  await sending.b.press(SEND); sending.device.hear()
  assert.deepEqual(seen(sending.a), [`101 Ana, ${UNSURE}`])
  assert.doesNotMatch(sending.a.message(), DISCARD_FIRST)
})

test('an update first seen with an unknown outcome is not to be discarded before checking', async () => {
  const { device, a, b } = await tabs(), restore = unreadable(device, a, 'blocked')
  await a.save('task-1', 'ana')
  device.answers['task-1'] = [lost]
  device.hear(); await b.press(SEND)
  restore(); await a.press(/^Read again$/)
  assert.deepEqual(seen(a), [`101 Ana, ${UNSURE}`])
  assert.match(a.message(), /after all: .* It may already have been applied\. Refresh tasks to check/); assert.doesNotMatch(a.message(), DISCARD_FIRST)
})

test('"not there" and "still listed" verdicts go once the list says otherwise', async () => {
  const device = browser(), a = await open(device), restore = unreadable(device, a, 'blocked')
  await a.save('task-1', 'ana')
  const bytes = device.data.get(KEY)!
  device.data.set(KEY, '[]'); restore()
  await a.press(/^Read again$/)
  assert.deepEqual(seen(a), []); assert.match(a.message(), /^This update is not on this device now/)
  device.data.set(KEY, bytes); a.hear()
  assert.deepEqual([seen(a), a.message()], [['101 Ana'], ''])
  const pair = await tabs([one]), back = unreadable(pair.device, pair.a, 'blocked')
  await pair.a.discard(0)
  pair.device.data.set(KEY, JSON.stringify([one])); back()
  await pair.a.press(/^Read again$/)
  assert.deepEqual(seen(pair.a), ['101 Ana']); assert.match(pair.a.message(), /was not discarded and is still listed/)
  await pair.b.discard(0); pair.device.hear()
  assert.deepEqual([seen(pair.a), pair.a.message()], [[], ''])
})

test('what is said about a sent update follows its row: marked, listed and safe to send again only while it is', async () => {
  // Recorded but not read back, so not sent.
  const held = await tabs([one]), restore = unreadable(held.device, held.a, 'blocked')
  await held.a.press(SEND); restore(); await held.a.press(/^Read again$/)
  assert.deepEqual(seen(held.a), [`101 Ana, ${UNSURE}`]); assert.match(held.a.message(), /because of this attempt, which did not go out/)
  held.device.hear(); await held.b.discard(0); await held.b.save('task-1', 'ben'); held.device.hear()
  assert.deepEqual(seen(held.a), ['101 Ben'])
  assert.match(held.a.message(), /was not sent this time/); assert.doesNotMatch(held.a.message(), /because of this attempt/)
  // No answer, and accepted with its copy stuck.
  for (const [answer, claim, fact] of [[lost, /Sending it again will not apply it twice/, /^No answer came back for Room 101/], [{ ok: true, data: {} }, /still listed\. Sending it again/, /^The update for Room 101 · deep_clean was sent/]] as const) {
    const { device, a, b } = await tabs([one])
    device.answers['task-1'] = [answer]
    if (answer !== lost) a.device.whenSending = () => { a.device.full = true }
    await a.press(SEND)
    assert.deepEqual(seen(a), [`101 Ana, ${UNSURE}`]); assert.match(a.message(), claim)
    device.hear(); await b.discard(0); await b.save('task-1', 'ben'); device.hear()
    assert.deepEqual(seen(a), ['101 Ben'])
    assert.match(a.message(), fact); assert.doesNotMatch(a.message(), claim)
    assert.match(a.message(), /It is no longer saved on this device: Assign to Ana\.$/)
  }
})

test('"cannot be read" is said only while it is true; that the update was not sent stays', async () => {
  const { a } = await tabs([one])
  a.device.blocked = true
  await a.press(SEND)
  assert.deepEqual(seen(a), ['101 Ana']); assert.match(a.message(), /^Room 101 · deep_clean was not sent\. The updates saved on this device cannot be read\.$/)
  a.device.blocked = false; a.hear()
  assert.deepEqual([seen(a), a.message(), a.problem()], [['101 Ana'], 'Room 101 · deep_clean was not sent.', undefined])
})

test('"Not discarded" goes once it no longer holds: here, in the other tab, or when the list can be read', async () => {
  const STILL = /^Not discarded\..*still listed and can still be sent/
  for (const by of ['a', 'b'] as const) {
    const pair = await tabs([one, two]), { device, a } = pair
    a.device.full = true
    await a.discard(0)
    assert.deepEqual(seen(a), ['101 Ana', '102 Ben']); assert.match(a.message(), STILL)
    a.device.full = false
    await pair[by].discard(0); device.hear()
    assert.deepEqual([kept(device), seen(a), a.message()], [['two'], ['102 Ben'], ''])
  }
  const other = await tabs([one, two])
  other.a.device.full = true
  await other.a.discard(0); await other.b.discard(1); other.device.hear()
  assert.deepEqual(seen(other.a), ['101 Ana']); assert.match(other.a.message(), STILL)
  // A discard that could not be read back, then another tried while it still cannot.
  const { device, a } = await tabs([one, two]), restore = unreadable(device, a, 'blocked')
  await a.discard(0); await a.discard(1)
  assert.match(a.message(), /not known whether this update was discarded.*Not discarded\. The updates saved on this device cannot be read/)
  restore()
  await a.discard(1)
  assert.doesNotMatch(a.message(), /Not discarded/)
})

test('discarding another row does not leave "Not discarded" about the first, which would read as if it were this one', async () => {
  const device = browser([one, two]), a = await open(device)
  a.device.full = true
  await a.discard(0)
  assert.match(a.message(), /^Not discarded\./)
  a.device.full = false
  await a.discard(1)
  assert.deepEqual([kept(device), seen(a), a.message()], [['one'], ['101 Ana'], ''])
})
