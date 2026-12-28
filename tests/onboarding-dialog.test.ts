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
function dialog(review = true) {
  const draft = { rooms: [{ roomNumber: 'A' }] }
  const state = {
    selectedTemplate: 'custom', step: 'template', currentJsonData: draft as unknown, customJsonApplied: false,
    isLoading: false, error: '', progressMessage: '',
    setSelectedTemplate(value: string) {
      state.selectedTemplate = value; state.step = 'template'; state.customJsonApplied = false; state.error = ''
    },
    setCustomJsonApplied(value: boolean) { state.customJsonApplied = value },
    setCurrentJsonData(data: unknown) { state.currentJsonData = data },
    resetDialogState() { state.customJsonApplied = false; state.step = 'template' },
  }
  const calls: ReturnType<typeof deferred>[] = [], refs: any[] = []
  let cursor = 0
  const ports: Record<string, any> = {
    react: { __esModule: true, default: {
      useRef(initial: any) { return refs[cursor++] ??= { current: initial } },
      useState(initial: string) {
        const i = cursor++; refs[i] ??= initial
        return [refs[i], (value: string) => { refs[i] = value }]
      },
    } },
    'react/jsx-runtime': jsx, 'next/navigation': { useRouter: () => ({ refresh() {} }) },
    '../utils/dataUtils': { getSeedForTemplate: (template: string) => ({ template }) },
    '../config/templates': { SECTION_DEFINITIONS: [], HOTEL_TEMPLATES: { minimal: {}, full: {}, custom: {} } },
    '../hooks/useOnboardingState': { useOnboardingState: () => state },
    '../hooks/useOnboardingApi': { useOnboardingApi: () => ({ runOnboarding() {
      const d = deferred(); calls.push(d); return d.promise
    } }) },
  }
  const tags = new Proxy({}, { get: (_, key) => String(key) }), mod: any = {}
  const close = { allow: false, closed: 0 }
  Function('exports', 'require', 'window', outputText)(mod, (id: string) => ports[id] ?? tags, { confirm: () => close.allow })
  const view = () => { cursor = 0; return all(mod.default({ isOpen: true, onClose() { close.closed++ } })) }
  const buttons = (label: string) => view().filter(n => n.type === 'Button' && text(n) === label).map(n => n.props)
  const edit = () => buttons('Edit custom JSON')[0]
  const part = (type: string) => view().find(n => n.type === type)?.props
  if (review) {
    const editor = part('CustomSetupSteps')
    editor.onDraftChange?.(JSON.stringify(draft)); editor.onJsonUpdate(draft)
  }
  return { draft, state, calls, view, buttons, part, edit, close }
}

test('refused custom review offers direct editing and retry without replacing the applied data', () => {
  const p = dialog(); p.state.step = 'progress'; p.state.error = 'Refused'
  assert.ok(p.view().some(n => n.props.role === 'alert' && text(n) === 'Refused'))
  assert.equal(p.buttons('Confirm').length, 2); assert.ok(p.buttons('Confirm').every(b => !b.disabled)); assert.ok(p.edit()); p.edit().onClick()
  assert.equal(p.state.selectedTemplate, 'custom'); assert.equal(p.state.error, '')
  const editor = p.part('CustomSetupSteps'); assert.equal(editor?.customJson, JSON.stringify(p.draft))
  assert.equal(p.buttons('Confirm').length, 0); assert.equal(p.buttons('Apply custom JSON first').length, 2)
  const corrected = { rooms: [{ roomNumber: 'B' }] }; editor.onDraftChange(JSON.stringify(corrected)); editor.onJsonUpdate(corrected)
  assert.equal(p.part('SectionRenderer')?.currentJsonData, corrected); assert.ok(p.edit()); assert.equal(p.calls.length, 0)
})

test('ordinary review edits retain the applied draft; unapplied JSON cannot confirm', () => {
  const p = dialog(); p.edit().onClick(); assert.equal(p.part('CustomSetupSteps')?.customJson, JSON.stringify(p.draft))
  const controls = p.buttons('Apply custom JSON first'); assert.equal(controls.length, 2)
  for (const control of controls) assert.equal(control.disabled, true)
  p.state.currentJsonData = null; p.state.selectedTemplate = 'full'
  assert.ok(p.buttons('Confirm').every(b => b.disabled)); assert.equal(p.edit(), undefined)
})

for (const via of ['minimal', 'full']) {
  test('custom starts empty; raw edits and last applied text survive ' + via + ' without restoring Confirm', () => {
    const p = dialog(false)
    const editor = () => p.part('CustomSetupSteps')
    const back = () => {
      p.part('Select').onValueChange(via)
      assert.deepEqual(p.part('SectionRenderer').currentJsonData, { template: via })
      p.state.currentJsonData = { rooms: [{ roomNumber: 'other' }] }
      assert.equal(editor(), undefined); assert.equal(p.part('SectionRenderer').selectedTemplate, via)
      p.part('RadioGroup').onValueChange('custom'); assert.equal(p.part('SectionRenderer'), undefined)
      assert.equal(p.buttons('Confirm').length, 0); assert.equal(p.buttons('Apply custom JSON first').length, 2)
    }
    assert.equal(editor().customJson, '')
    editor().onDraftChange('{ '); back(); assert.equal(editor().customJson, '{ ')
    const raw = '  ' + JSON.stringify(p.draft) + ' '
    editor().onDraftChange(raw); editor().onJsonUpdate(p.draft)
    assert.equal(p.part('SectionRenderer').currentJsonData, p.draft)
    back(); assert.equal(editor().customJson, raw); assert.equal(p.calls.length, 0)
  })
}

test('cancel can keep a hidden draft or explicitly discard it on close', () => {
  const p = dialog(false)
  p.part('CustomSetupSteps').onDraftChange?.('unfinished')
  p.part('Select').onValueChange('full'); p.part('Dialog').onOpenChange(false)
  assert.equal(p.close.closed, 0); p.part('Select').onValueChange('custom')
  assert.equal(p.part('CustomSetupSteps').customJson, 'unfinished')
  p.close.allow = true; p.part('Dialog').onOpenChange(false)
  assert.equal(p.close.closed, 1); assert.equal(p.part('CustomSetupSteps').customJson, '')
  assert.equal(p.calls.length, 0)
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

test('starter choice, replacement refusal and validation are separate from review', () => {
  const file = path.join(path.dirname(fileName), 'CustomSetupSteps.tsx')
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  let raw = '', allow = false
  const reviews: unknown[] = []
  const hooks = { useCallback: (fn: any) => fn, useState: (v: any) => [typeof v === 'function' ? v() : v, () => {}], useRef: () => ({ current: 0 }), useLayoutEffect() {} }
  const ports: Record<string, any> = {
    react: { __esModule: true, default: hooks, ...hooks }, 'react/jsx-runtime': jsx,
    '../utils/dataUtils': { getSeedForTemplate: (source: string) => ({ source }) },
    '@/features/platform/onboarding/lib/hotelOnboardingSchema': { validateHotelOnboardingData: (data: any) =>
      data.source ? { success: true, data } : { success: false, errors: ['Invalid'] } },
  }
  const mod: any = {}, tags = new Proxy({}, { get: (_, key) => String(key) })
  Function('exports', 'require', 'window', source)(mod, (id: string) => ports[id] ?? tags, { confirm: () => allow })
  const nodes = () => all(mod.CustomSetupSteps({ customJson: raw, onDraftChange: (s: string) => { raw = s }, onJsonUpdate: (data: unknown) => reviews.push(data) }))
  const button = (label: string) => nodes().find(n => n.type === 'Button' && text(n) === label)?.props
  assert.ok(button('Apply Configuration').disabled)
  assert.ok(button('Start from Basic')); assert.ok(button('Start from Complete'))
  button('Start from Basic').onClick(); assert.deepEqual(JSON.parse(raw), { source: 'minimal' })
  button('Start from Complete').onClick(); assert.deepEqual(JSON.parse(raw), { source: 'minimal' })
  allow = true; button('Start from Complete').onClick(); assert.deepEqual(JSON.parse(raw), { source: 'full' })
  for (const value of ['{', '{}']) {
    nodes().find(n => n.type === 'Textarea').props.onChange({ target: { value } })
    assert.equal(raw, value); button('Apply Configuration').onClick()
  }
  assert.deepEqual(reviews, [])
  raw = '{"source":"own"}'; button('Apply Configuration').onClick(); assert.deepEqual(reviews, [{ source: 'own' }])
})

test('the handler also checks eligibility before calling the setup hook', () => {
  const p = dialog(); p.state.customJsonApplied = false
  for (const b of p.buttons('Apply custom JSON first')) void b.onClick()
  assert.equal(p.calls.length, 0)
})
