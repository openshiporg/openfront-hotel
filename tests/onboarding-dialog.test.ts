// Onboarding dialog controls only. No transport, setup operation or data import.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

const fileName = path.resolve(__dirname, '../features/platform/onboarding/components/OnboardingDialog.tsx')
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
function dialog() {
  const draft = { rooms: [{ roomNumber: 'A' }] }
  const state = {
    selectedTemplate: 'custom', step: 'template', currentJsonData: draft as unknown, customJsonApplied: true,
    isLoading: false, error: '', progressMessage: '',
    setSelectedTemplate(value: string) {
      state.selectedTemplate = value; state.step = 'template'; state.customJsonApplied = false; state.error = ''
    },
    setCustomJsonApplied(value: boolean) { state.customJsonApplied = value },
    setCurrentJsonData(data: unknown) { state.currentJsonData = data },
  }
  const calls: ReturnType<typeof deferred>[] = [], refs: any[] = []
  let cursor = 0
  const ports: Record<string, any> = {
    react: { __esModule: true, default: { useRef(initial: any) { return refs[cursor++] ??= { current: initial } } } },
    'react/jsx-runtime': jsx, 'next/navigation': { useRouter: () => ({}) },
    '../config/templates': { SECTION_DEFINITIONS: [], HOTEL_TEMPLATES: { minimal: {}, full: {}, custom: {} } },
    '../hooks/useOnboardingState': { useOnboardingState: () => state },
    '../hooks/useOnboardingApi': { useOnboardingApi: () => ({ runOnboarding() {
      const d = deferred(); calls.push(d); return d.promise
    } }) },
  }
  const tags = new Proxy({}, { get: (_, key) => String(key) }), mod: any = {}
  Function('exports', 'require', outputText)(mod, (id: string) => ports[id] ?? tags)
  const view = () => { cursor = 0; return all(mod.default({ isOpen: true, onClose() {} })) }
  const buttons = (label: string) => view().filter(n => n.type === 'Button' && text(n) === label).map(n => n.props)
  const edit = () => buttons('Edit custom JSON')[0]
  const part = (type: string) => view().find(n => n.type === type)?.props
  return { draft, state, calls, view, buttons, part, edit }
}

test('refused custom review offers direct editing and retry without replacing the applied data', () => {
  const p = dialog(); p.state.step = 'progress'; p.state.error = 'Refused'
  assert.ok(p.view().some(n => n.props.role === 'alert' && text(n) === 'Refused'))
  assert.equal(p.buttons('Confirm').length, 2); assert.ok(p.buttons('Confirm').every(b => !b.disabled)); assert.ok(p.edit()); p.edit().onClick()
  assert.equal(p.state.selectedTemplate, 'custom'); assert.equal(p.state.error, '')
  const editor = p.part('CustomSetupSteps'); assert.equal(editor?.currentJson, p.draft)
  assert.equal(p.buttons('Confirm').length, 0); assert.equal(p.buttons('Apply custom JSON first').length, 2)
  const corrected = { rooms: [{ roomNumber: 'B' }] }; editor.onJsonUpdate(corrected)
  assert.equal(p.part('SectionRenderer')?.currentJsonData, corrected); assert.ok(p.edit()); assert.equal(p.calls.length, 0)
})

test('ordinary review edits retain the applied draft; unapplied JSON cannot confirm', () => {
  const p = dialog(); p.edit().onClick(); assert.equal(p.part('CustomSetupSteps')?.currentJson, p.draft)
  const controls = p.buttons('Apply custom JSON first'); assert.equal(controls.length, 2)
  for (const control of controls) assert.equal(control.disabled, true)
  p.state.currentJsonData = null; p.state.selectedTemplate = 'full'
  assert.ok(p.buttons('Confirm').every(b => b.disabled)); assert.equal(p.edit(), undefined)
})

test('the progress heading names the selected setup and editing stays unavailable while busy or done', () => {
  const p = dialog(); p.state.step = 'progress'; p.state.isLoading = true
  for (const [template, label] of [['minimal', 'basic'], ['full', 'complete'], ['custom', 'custom']]) {
    p.state.selectedTemplate = template
    assert.ok(p.view().some(n => n.type === 'h4' && text(n) === 'Creating ' + label + ' setup'))
    assert.equal(p.edit(), undefined); assert.equal(p.buttons('Confirm').length, 0)
  }
  p.state.isLoading = false; p.state.selectedTemplate = 'minimal'; assert.equal(p.edit(), undefined)
  p.state.selectedTemplate = 'custom'; p.state.step = 'done'
  assert.equal(p.edit(), undefined); assert.equal(p.buttons('Confirm').length, 0)
})

for (const first of [0, 1]) {
  test('footer ' + first + ' shares one pending confirmation and unlocks for explicit retry', async () => {
    const p = dialog(); const buttons = p.buttons('Confirm'); assert.equal(buttons.length, 2)
    assert.ok(buttons.every(b => !b.disabled)); const pending = buttons[first].onClick()
    void p.buttons('Confirm')[1 - first].onClick(); assert.equal(p.calls.length, 1)
    p.calls[0].resolve(undefined); await pending
    p.state.step = 'progress'; p.state.error = 'Refused'
    const retry = p.buttons('Confirm')[1 - first].onClick(); assert.equal(p.calls.length, 2)
    p.calls[1].resolve(undefined); await retry
  })
}

test('the handler also checks eligibility before calling the setup hook', () => {
  const p = dialog(); p.state.customJsonApplied = false
  for (const b of p.buttons('Apply custom JSON first')) void b.onClick()
  assert.equal(p.calls.length, 0)
})
