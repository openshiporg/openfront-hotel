import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Dispatch: when no answer comes back for a sent update, the property may have applied it. It must not be described as
// saved on this device only, must not be sent again by itself, and must keep its key so sending it again is safe.
// The real HousekeepingDispatch. Hooks (with effects), form components, storage and the server actions are in memory.
// Run: node --import tsx --test tests/housekeeping-unconfirmed-send.test.ts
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
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const text = (node: any): string => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''

const KEY = 'hotel-housekeeping-commands-v1'
type Person = { id: string; name?: string }
const ana = { id: 'ana', name: 'Ana' }, ben = { id: 'ben', name: 'Ben' }, cy = { id: 'cy', name: 'Cy' }
const room = (assignedTo: Person | null, revision = 1, id = 'task-1') => ({
  id, status: 'pending', taskType: 'deep_clean', updatedAt: `2026-01-01T00:00:0${revision}.000Z`, room: { roomNumber: '101' }, assignedTo,
})

/** Dispatch with its staff loaded; `queued` is what an earlier visit left on this device, `answers` the server's replies. */
async function dispatch(first: any[], loaded: Person[], { queued = [] as any[] | string, answers = [] as any[] } = {}) {
  let tasks = first, index = 0, changed = false
  /** `fullOnceSending`: storage fills up while an update is on its way, after it was recorded as being sent. */
  const device = { full: false, fullOnceSending: false }
  const slots: any[] = [], stored = new Map([[KEY, typeof queued === 'string' ? queued : JSON.stringify(queued)]]), sent: any[] = []
  let effects: Array<() => unknown> = []
  const React = {
    useState: (initial: unknown) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: unknown) => { if (!Object.is(slot.value, next)) { slot.value = next; changed = true } }]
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
    '../actions': { getHousekeepingStaffCapabilities: async () => ({ staff: loaded }), updateHousekeepingTaskAction: async (...args: unknown[]) => { sent.push(args); if (device.fullOnceSending) device.full = true; const answer = await answers.shift(); if (answer instanceof Error) throw answer; return answer ?? { ok: true, data: {} } } },
    '@/features/platform/lib/actionOutcome': compile('features/platform/lib/actionOutcome.ts', {}),
    '@/features/keystone/workforce/inspectionChecklist': compile('features/keystone/workforce/inspectionChecklist.ts', {}),
  }, { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { if (device.full) throw new Error('QuotaExceededError'); stored.set(key, value) } } })
  const view = () => {
    for (let pass = 0; pass < 10; pass++) {
      index = 0; changed = false; effects = []
      const tree = HousekeepingDispatch({ tasks, staff: [], onRefresh() {} })
      effects.forEach(run => run())
      if (!changed) return tree
    }
    throw new Error('Render did not settle')
  }
  const field = (id: string) => all(view()).find(node => node.props.id === id)
  const change = (id: string, value: string) => { field(id).props.onChange({ target: { value } }); view() }
  const button = (label: RegExp) => all(view()).find(node => node.type === 'button' && label.test(text(node)))
  view()
  await new Promise(resolve => setImmediate(resolve))
  return {
    sent, device, stored: () => JSON.parse(stored.get(KEY)!),
    choose: (id: string) => change('dispatch-task', id), assign: (id: string) => change('dispatch-staff', id), note: (value: string) => change('dispatch-notes', value),
    refresh: (next: any[]) => { tasks = next; view() },
    /** What the task picker shows: a browser select whose value has no option shows its first one. */
    task: () => {
      const picker = field('dispatch-task'), options = all(picker).filter(node => node.type === 'option')
      return text(options.find(option => option.props.value === picker.props.value) ?? options[0])
    },
    assignee: () => field('dispatch-staff').props.value, notes: () => field('dispatch-notes').props.value,
    /** For each saved update: whether its row, and its button's name, say it may already be applied. */
    marked: () => all(view()).filter(node => node.type === 'li').map(row => {
      const shown = all(row).some(node => node.props.label === 'May already be applied')
      assert.equal(/may already be applied$/.test(all(row).find(node => node.type === 'button').props['aria-label']), shown)
      return shown
    }),
    callout: () => { const node = all(view()).find(item => /saved on this device/.test(item.props.title ?? '')); return node && `${node.props.title}. ${text(node.props.children)}` },
    message: () => all(view()).filter(node => node.type === 'p' && node.props.feedback).map(node => node.props.feedback.text).join(),
    canSave: () => [SAVE, COMPLETE].map(label => !button(label).props.disabled),
    /** Runs the button's action even when it is disabled, as a click already under way would. */
    press: async (label: RegExp) => { await button(label).props.onClick(); view() },
  }
}
const SAVE = /Save assignment/, COMPLETE = /Mark complete/, SEND = /^Send \d+ saved/
const lost = new TypeError('Failed to fetch')
const LOCAL = '1 update saved on this device only. Other staff cannot see these updates until you send them.'
const UNSURE = '1 update saved on this device. 1 may already have been applied. Refresh tasks to check; discarding an update here does not undo it.'

/** The message the real server action returns when it gets no answer from the property's API. */
function serverLostAnswer() {
  const security = compile('features/dashboard/lib/security.ts', {})
  const { requireActionData, toActionResult } = compile('features/platform/lib/actionResult.ts', {
    'server-only': {}, '@/features/dashboard/lib/security': security,
    '@/features/platform/lib/safeGraphQLError': compile('features/platform/lib/safeGraphQLError.ts', { '@/features/keystone/lib/hotelGraphqlErrors': compile('features/keystone/lib/hotelGraphqlErrors.ts', { graphql: nodeRequire('graphql') }) }),
  })
  return toActionResult(async () => requireActionData({ success: false, error: security.publicGraphQLErrorMessage(lost) }))
}
async function saved(answers: any[]) {
  const ui = await dispatch([room(null)], [ana, ben], { answers })
  ui.choose('task-1')
  ui.assign('ana')
  await ui.press(SAVE)
  return ui
}

test('an update whose answer was lost is not called device-only, is not sent again by itself, and keeps its key', async () => {
  for (const answer of [lost, serverLostAnswer()]) {
    const ui = await saved([answer])
    assert.equal(ui.callout(), LOCAL)
    const [before] = ui.stored()
    await ui.press(SEND)
    assert.match(ui.message(), /^No answer came back for Room 101 · deep_clean, so it may already have been applied/)
    assert.deepEqual([ui.callout(), ui.marked(), ui.sent.length], [UNSURE, [true], 1])
    ui.refresh([room(ana, 2)])
    assert.deepEqual([ui.callout(), ui.marked(), ui.sent.length], [UNSURE, [true], 1])
    await ui.press(SEND)
    assert.deepEqual(ui.sent[1], ['task-1', 'pending', before.options])
    assert.deepEqual([ui.stored(), ui.callout()], [[], undefined])
  }
})

test('the page closing while an update is being sent leaves it marked when Dispatch is opened again', async () => {
  let answer = (_: unknown) => {}
  const ui = await saved([new Promise(resolve => { answer = resolve })])
  const sending = ui.press(SEND)
  const reopened = await dispatch([room(null)], [ana], { queued: ui.stored() })
  assert.deepEqual([reopened.callout(), reopened.marked(), reopened.sent.length], [UNSURE, [true], 0])
  answer({ ok: true, data: {} })
  await sending
  assert.deepEqual(ui.stored(), [])
})

test('a stated refusal is still device-only, and later updates are not sent or marked', async () => {
  const ui = await saved([{ ok: false, message: 'Task changed.' }])
  ui.assign('ben')
  await ui.press(SAVE)
  const before = ui.stored()
  await ui.press(SEND)
  assert.match(ui.message(), /^Task changed\. The remaining updates stay on this device/)
  assert.deepEqual([ui.stored(), ui.marked(), ui.sent.length], [before, [false, false], 1])
  assert.match(ui.callout()!, /^2 updates saved on this device only\. Other staff cannot see/)
})

test('a refusal on a later try does not settle what happened to the first one', async () => {
  const ui = await saved([lost, { ok: false, message: 'Not authorized to update housekeeping tasks.' }])
  ui.assign('ben')
  await ui.press(SAVE)
  await ui.press(SEND)
  assert.deepEqual([ui.marked(), ui.sent.length], [[true, false], 1])
  await ui.press(SEND)
  assert.match(ui.message(), /^Not authorized/)
  assert.deepEqual([ui.marked(), ui.stored().map((item: any) => Boolean(item.unconfirmed)), ui.sent.length], [[true, false], [true, false], 2])
})

test('with storage full, a lost answer or a sent copy that cannot be removed is still marked on screen', async () => {
  for (const answer of [lost, { ok: true, data: {} }]) {
    const ui = await saved([answer])
    ui.device.fullOnceSending = true
    await ui.press(SEND)
    assert.deepEqual([ui.callout(), ui.marked(), ui.sent.length], [UNSURE, [true], 1])
  }
})

test('an update that is confirmed leaves nothing behind', async () => {
  const ui = await saved([])
  await ui.press(SEND)
  assert.deepEqual([ui.message(), ui.stored(), ui.callout()], ['All saved updates were sent.', [], undefined])
})
