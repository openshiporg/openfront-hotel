// Property details screen with deferred, inert workspace and save boundaries.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const fileName = path.resolve(__dirname, '../features/platform/property/screens/PropertySettingsPage.tsx')
const { outputText, diagnostics } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
})
assert.deepEqual(diagnostics, [])
const jsx = createRequire(__filename)('react/jsx-runtime')
const all = (n: any): any[] => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.actions), ...all(n.props.meta), ...all(n.props.button), ...all(n.props.children)] : []
const text = (n: any): string => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : typeof n === 'string' ? n : ''
function deferred() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settings = { propertyName: 'Juniper', contactEmail: 'desk@example.test', contactPhone: '5550100', addressLine1: '1 Test St' }
const workspace = { state: 'configured', settings }
const receipt = { id: '1', propertyName: 'North', contactEmail: 'north@example.test', pricingVersion: 1 }
function editor() {
  const reads: ReturnType<typeof deferred>[] = [], writes: ReturnType<typeof deferred>[] = []
  const inputs: Record<string, string>[] = [], notices: string[] = [], slots: any[] = []
  let cursor = 0, refreshes = 0, warning = false, effects: any[] = []
  const hooks = {
    useState(initial: any) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (v: any) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
    },
    useRef(value: any) { return slots[cursor++] ??= { current: value } },
    useMemo: (fn: any) => fn(), useCallback: (fn: any) => fn, useEffect(fn: any) { effects.push(fn) },
  }
  const ports: Record<string, any> = {
    react: { __esModule: true, ...hooks }, 'react/jsx-runtime': jsx,
    'next/navigation': { useRouter: () => ({ refresh: () => refreshes++ }) },
    sonner: { toast: { error: (_: string, o: any) => notices.push(o.description), success: (s: string) => notices.push(s) } },
    '../lib/icon-registry': { HUE_PRESETS: [], LOGO_ICONS: [] },
    '../lib/store-logo': { effectiveStoreLogoHue: () => 'blue', DEFAULT_STORE_LOGO_COLOR: 'blue' },
    '@/lib/utils': { cn: () => '' },
    '@/features/platform/lib/format': { minorToDollars: String, dollarsToMinor: Number, formatMoneyMinor: String },
    '@/features/platform/lib/actionOutcome': { unwrapAction(result: any) { if (!result.ok) throw new Error(result.message); return result.data } },
    '../actions': {
      getPropertySettingsWorkspace() { const d = deferred(); reads.push(d); return d.promise },
      updatePropertySettingsAction(input: Record<string, string>) {
        const d = deferred(); writes.push(d); inputs.push(input); return d.promise
      },
    },
  }
  const tags = new Proxy({}, { get: (_, key) => String(key) }), mod: any = {}
  Function('exports', 'require', 'window', outputText)(mod, (id: string) => ports[id] ?? tags, {
    addEventListener() { warning = true }, removeEventListener() { warning = false },
  })
  const view = () => { cursor = 0; effects = []; return all(mod.default()) }
  const part = (type: string) => view().find(n => n.type === type)?.props
  const input = (id: string) => view().find(n => n.type === 'FieldInput' && n.props.id === id)?.props
  const set = (id: string, value: string) => input(id).onChange({ target: { value } })
  view(); const leave = effects[0]()
  return { reads, writes, inputs, notices, part, input, set, refreshes: () => refreshes,
    status: () => part('StatusPill')?.label,
    warned() { view(); warning = false; effects[1](); return warning },
    remountEffect() { leave?.(); view(); effects[0]() },
    edit() { set('propertyName', ' North '); set('contactEmail', 'North@example.test') },
    submit() { part('form').onSubmit({ preventDefault() {} }) },
    buttons: () => view().filter(n => n.type === 'Button' && ['Discard', 'Save Changes'].includes(text(n))),
    async answer(read: ReturnType<typeof deferred>, result: object) {
      if (result instanceof Error) read.reject(result)
      else read.resolve(result)
      await new Promise(resolve => setImmediate(resolve))
    },
  }
}
async function opened() {
  const p = editor(); await p.answer(p.reads[0], workspace); p.edit(); return p
}

test('failed read, including blank error, never offers setup; successful missing retry does', async () => {
  const p = editor(); await p.answer(p.reads[0], new Error(''))
  assert.equal(p.part('form'), undefined); assert.ok(p.part('WorkspaceError').message)
  void p.part('WorkspaceError').onRetry(); assert.ok(p.part('WorkspaceLoading'))
  await p.answer(p.reads[1], { state: 'missing', settings: null })
  assert.equal(p.status(), 'Not set up'); assert.ok(p.part('form'))
})

for (const stale of [workspace, new Error('Old failure')]) {
  test('late ' + (stale instanceof Error ? 'error' : 'read') + ' cannot remove an edited form', async () => {
    const p = editor(); p.remountEffect(); await p.answer(p.reads[1], workspace); p.edit()
    await p.answer(p.reads[0], stale)
    assert.equal(p.input('propertyName')?.value, ' North '); assert.equal(p.input('contactEmail').value, 'North@example.test')
    assert.equal(p.status(), '2 unsaved changes'); assert.ok(p.warned())
  })
}

test('overlapping retries in the same mount cannot overwrite later typing', async () => {
  const p = editor(); await p.answer(p.reads[0], new Error('Offline'))
  const retry = p.part('WorkspaceError').onRetry
  void retry(); void retry(); await p.answer(p.reads[2], workspace); p.edit()
  await p.answer(p.reads[1], workspace)
  assert.equal(p.input('propertyName').value, ' North '); assert.equal(p.input('contactEmail').value, 'North@example.test')
  assert.equal(p.status(), '2 unsaved changes')
})

test('old completion does not expose defaults before the active read', async () => {
  const p = editor(); p.remountEffect(); await p.answer(p.reads[0], workspace)
  assert.ok(p.part('WorkspaceLoading')); assert.equal(p.part('form'), undefined)
})

test('refusal retains text for explicit retry; a matched receipt reflects normalized name and email', async () => {
  const p = await opened(); p.submit(); await p.answer(p.writes[0], { ok: false, message: 'Refused' })
  assert.deepEqual(p.notices, ['Refused']); assert.equal(p.refreshes(), 0); assert.ok(p.warned())
  assert.equal(p.input('propertyName').value, ' North '); assert.equal(p.input('contactEmail').value, 'North@example.test')
  assert.ok(p.buttons().every(b => !b.props.disabled)); p.submit(); assert.deepEqual(p.inputs[0], p.inputs[1])
  assert.equal(p.inputs[1].propertyName, ' North '); assert.equal(p.inputs[1].contactEmail, 'North@example.test')
  await p.answer(p.writes[1], { ok: true, data: receipt })
  assert.equal(p.input('propertyName').value, 'North'); assert.equal(p.input('contactEmail').value, receipt.contactEmail)
  assert.equal(p.status(), 'All changes saved'); assert.equal(p.warned(), false); assert.equal(p.refreshes(), 1)
})

test('typing back to the previous details during save is not a clean state; discard restores acknowledged details', async () => {
  const p = await opened(); p.submit(); p.set('propertyName', settings.propertyName); p.set('contactEmail', settings.contactEmail)
  assert.equal(p.status(), 'Saving settings…'); assert.ok(p.warned())
  await p.answer(p.writes[0], { ok: true, data: receipt })
  assert.equal(p.input('propertyName').value, settings.propertyName); assert.equal(p.input('contactEmail').value, settings.contactEmail)
  assert.equal(p.status(), '2 unsaved changes'); assert.match(p.notices[0], /Later edits are not included/)
  p.buttons().find(b => text(b) === 'Discard').props.onClick()
  assert.equal(p.input('propertyName').value, 'North'); assert.equal(p.input('contactEmail').value, receipt.contactEmail)
})

test('overlapping submits do not duplicate; newer phone edit survives a name acknowledgement', async () => {
  const p = await opened(); const send = p.part('form').onSubmit
  send({ preventDefault() {} }); send({ preventDefault() {} }); assert.equal(p.writes.length, 1)
  p.set('contactPhone', '5550101'); await p.answer(p.writes[0], { ok: true, data: receipt })
  assert.equal(p.input('contactPhone').value, '5550101'); assert.equal(p.status(), '1 unsaved change')
})

for (const key of ['id', 'propertyName', 'contactEmail']) {
  test('unconfirmed ' + key + ' keeps draft without success, discard or resubmit', async () => {
    const p = await opened(); p.submit(); await p.answer(p.writes[0], { ok: true, data: { ...receipt, [key]: 'other' } })
    assert.equal(p.status(), 'Save unconfirmed'); assert.equal(p.part('Callout').role, 'alert')
    assert.equal(p.input('propertyName').value, ' North '); assert.equal(p.input('contactEmail').value, 'North@example.test')
    assert.deepEqual(p.notices, []); assert.equal(p.refreshes(), 0); assert.ok(p.warned())
    assert.equal(p.buttons().length, 3); assert.ok(p.buttons().every(b => b.props.disabled)); p.submit(); assert.equal(p.writes.length, 1)
    p.set('propertyName', settings.propertyName); p.set('contactEmail', settings.contactEmail)
    assert.ok(p.warned()); assert.equal(p.status(), 'Save unconfirmed')
  })
}
