'use client';
import React from 'react';
import { CloudUpload, ListPlus, RefreshCw, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ActionMessage, CheckboxField, Field, FieldInput, FormGrid, FormNote, NativeSelect, type Feedback } from '@/features/platform/components/Form';
import { StatusPill } from '@/features/platform/components/StatusPill';
import { Callout } from '@/features/platform/components/Surface';
import { humanize } from '@/features/platform/lib/format';
import { getHousekeepingStaffCapabilities, updateHousekeepingTaskAction } from '../actions';
import { unwrapAction } from '@/features/platform/lib/actionOutcome';
import { INSPECTION_CHECKLIST_NOTE, requiresInspectionChecklist } from '@/features/keystone/workforce/inspectionChecklist';

type Task = { id: string; status: string; taskType: string; updatedAt?: string; room?: { roomNumber?: string }; assignedTo?: { id: string; name?: string } | null };
/** `unconfirmed`: sent at least once without a clear answer, so the property may already have applied it. */
type Pending = { taskId: string; status: string; unconfirmed?: true; options: { assignedToId: string | null; notes: string; idempotencyKey: string; expectedStatus: string; expectedUpdatedAt?: string } };
const STORAGE_KEY = 'hotel-housekeeping-commands-v1';
/** What the server action returns when it lost the answer itself (actionResult.ts), as opposed to a stated refusal. */
const NO_ANSWER = /^(The )?request could not be completed/i;
const TOO_OLD = 'This saved update is out of date. Refresh tasks and enter it again.';
/** The task changed after the update was saved (housekeepingTasks.ts). The saved version never changes, so neither does the refusal. */
const CONFLICT = /resolve the offline update conflict/i;

/** What this device holds, shared by every tab of this browser. `list` is only what was read: empty unless state is 'list'. */
type Stored = { state: 'list' | 'missing' | 'blocked' | 'damaged'; raw: string | null; list: Pending[] };
const isText = (value: unknown): value is string => typeof value === 'string';
function isPending(value: unknown): value is Pending {
  const item = value as Partial<Pending> | null, options = item?.options as Partial<Pending['options']> | null | undefined;
  return Boolean(item && isText(item?.taskId) && item.taskId && isText(item.status) && item.status && (item.unconfirmed === undefined || item.unconfirmed === true)
    && options && isText(options.idempotencyKey) && options.idempotencyKey && (options.assignedToId === null || isText(options.assignedToId))
    && isText(options.notes) && isText(options.expectedStatus) && (options.expectedUpdatedAt === undefined || isText(options.expectedUpdatedAt)));
}
function readStored(): Stored {
  let raw: string | null;
  try { raw = localStorage.getItem(STORAGE_KEY); } catch { return { state: 'blocked', raw: null, list: [] }; }
  if (raw === null) return { state: 'missing', raw, list: [] };
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list) && list.every(isPending) && new Set(list.map(item => item.options.idempotencyKey)).size === list.length) return { state: 'list', raw, list };
  } catch { /* damaged */ }
  return { state: 'damaged', raw, list: [] };
}
/**
 * Edits the stored list as it is now. A tab's own copy is never written back: it may hold what another tab sent or discarded.
 * `edit` returns null when nothing needs to change. A list that cannot be read is left alone, and so is a missing one unless
 * `create`. Browsers offer no atomic edit here: a write by another tab between the last read and setItem is lost.
 *
 * done: `stored` is what the device holds now. unusable: nothing was tried. refused: the device did not take the change.
 * unknown: the change was tried, but the list could not be read afterwards, so it may or may not be there.
 */
function editStored(edit: (list: Pending[]) => Pending[] | null, create = false): { outcome: 'done' | 'unusable' | 'refused' | 'unknown'; stored: Stored } {
  for (let attempt = 0; attempt < 3; attempt++) {
    const stored = readStored();
    if (stored.state !== 'list' && !(create && stored.state === 'missing')) return { outcome: 'unusable', stored };
    const next = edit(stored.list);
    if (!next) return { outcome: 'done', stored };
    if (readStored().raw !== stored.raw) continue;
    const raw = JSON.stringify(next);
    let threw = false;
    try { localStorage.setItem(STORAGE_KEY, raw); } catch { threw = true; }
    const now = readStored();
    if (now.state === 'blocked' || now.state === 'damaged') return { outcome: 'unknown', stored: now };
    return { outcome: threw && now.raw !== raw ? 'refused' : 'done', stored: now };
  }
  return { outcome: 'refused', stored: readStored() };
}
/**
 * Marks an update as being sent. The first send puts the mark last in the entry; any later one, from any tab, moves it to the
 * front, where it stays. So the first send can tell whether the mark is still only its own, and must not be cleared if not.
 */
function markSending({ unconfirmed, ...item }: Pending): Pending {
  return unconfirmed ? { unconfirmed: true, ...item } : { ...item, unconfirmed: true };
}

type Check = { kind: 'save' | 'discard'; item: Pending; result: 'unknown' | 'there' | 'not there'; seen?: Pending; noteChanged?: boolean };
/**
 * Why sending stopped. `text` and `rest` are what happened. `now` is about what is on the device, so it is shown only while
 * that holds: while `row` is stored exactly as given or, without a row, while the list cannot be read.
 */
type SendProblem = { text: string; now?: string; row?: Pending; rest?: string; item?: Pending };
const isExactly = (a: Pending, b: Pending) => JSON.stringify(a) === JSON.stringify(b);
const isSameKey = (a: Pending, b: Pending) => a.options.idempotencyKey === b.options.idempotencyKey;

/** Asks for exactly the same thing of the same version of the task; everything but the key. */
const isSameUpdate = (a: Pending, b: Pending) => a.taskId === b.taskId && a.status === b.status
  && (['assignedToId', 'notes', 'expectedStatus', 'expectedUpdatedAt'] as const).every(field => a.options[field] === b.options[field]);

/**
 * Assignment, inspection and completion commands queued on this device and
 * synced to the property. The server rechecks permissions and revisions.
 */
export function HousekeepingDispatch({ tasks, tasksRead = 'done', staff, onRefresh }: { tasks: Task[]; tasksRead?: 'loading' | 'failed' | 'done'; staff: Array<{ id: string; name: string }>; onRefresh: () => unknown }) {
  const [taskId, setTaskId] = React.useState('');
  const [staffId, setStaffId] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [inspected, setInspected] = React.useState(false);
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  const [busy, setBusy] = React.useState(false);
  const sending = React.useRef(false);
  // The saved update that stopped the last send, by its own key: a room can have several. Kept for display only.
  const [refused, setRefused] = React.useState<{ key: string; reason: string } | null>(null);
  // Why the last send stopped. Apart from `feedback`, which a newer version of the open task clears or replaces.
  const [sendProblem, setSendProblem] = React.useState<SendProblem | null>(null);
  // Why the last discard did not happen; like `now` above, shown only while it holds.
  const [discardProblem, setDiscardProblem] = React.useState<{ now: string; row?: Pending } | null>(null);
  const [loadedStaff, setLoadedStaff] = React.useState<typeof staff | null>(null);
  const [staffRead, setStaffRead] = React.useState<'loading' | 'failed' | 'retrying' | 'done'>('loading');
  // Until the staff request succeeds, use the staff the page loaded with its tasks; both follow the same eligibility.
  const dispatchStaff = loadedStaff ?? staff;
  const [pending, setPending] = React.useState<Pending[]>([]);
  // Set when the stored list could not be read, or has been cleared. `pending` is then only what was last read: for reference,
  // never written or sent. The ref holds both for work that outlives a render.
  const [device, setDevice] = React.useState<Stored | null>(null);
  const shown = React.useRef<{ list: Pending[]; device: Stored | null }>({ list: [], device: null });
  // Reference rows that turned out not to be saved any more. Named until dismissed, so they can be checked and entered again.
  const [gone, setGone] = React.useState<Pending[]>([]);
  // A save or discard whose result could not be read back. Until a later read settles it, nothing else is saved or sent: a
  // correction could otherwise be added to an update the operator was never told is there.
  const [check, setCheck] = React.useState<Check | null>(null);
  const checking = React.useRef<Check | null>(null);

  // Only open tasks can be picked, so a selected task that is completed, or leaves the list, is no longer selected.
  const openTasks = tasks.filter(task => task.status !== 'completed');
  // A checklist confirmation belongs to one task at one revision; selecting another task or
  // receiving a newer revision clears it.
  const selectedRevision = tasks.find(item => item.id === taskId)?.updatedAt;
  const selectedIsOpen = openTasks.some(item => item.id === taskId);
  // A note typed for this task and not yet saved outlives a newer revision. One already saved does not, so it cannot be
  // added twice, and choosing another task drops it.
  const noteUnsaved = React.useRef(false);
  React.useEffect(() => {
    setInspected(false);
    if (!noteUnsaved.current) { setNotes(''); setFeedback(null); return; }
    setFeedback({ tone: 'info', text: selectedIsOpen ? 'This task was refreshed. Check your unsaved note before saving.' : 'This task is no longer open. Your note has not been saved.' });
  }, [taskId, selectedRevision, selectedIsOpen]);
  // After the effect above, which would otherwise clear a failed read's message as the page opens.
  React.useEffect(() => {
    showStored(readStored());
    if (shown.current.device) setFeedback({ tone: 'error', text: 'Updates saved on this device could not be read.' });
    if (typeof window === 'undefined') return;
    // Another tab changed the list, or cleared everything (no key). What the event carries may already be out of date.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      showStored(readStored());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // An assignee chosen here stands only while the task still has the assignee it was chosen over. Once someone
  // reassigns the task, show theirs, so saving cannot hand the room back. Other changes to the task keep the choice.
  const selectedTask = openTasks.find(item => item.id === taskId);
  const listed = Boolean(selectedTask);
  const currentAssigneeId = selectedTask?.assignedTo?.id || '';
  const chosenOver = React.useRef('');
  React.useEffect(() => {
    if (!listed) return;
    const previous = chosenOver.current;
    chosenOver.current = currentAssigneeId;
    if (previous === currentAssigneeId || staffId === currentAssigneeId) return;
    setStaffId(currentAssigneeId);
    setFeedback({ tone: 'info', text: 'This task was reassigned. The current assignee is now selected.' });
  }, [taskId, listed, currentAssigneeId, staffId]);
  function loadStaff() {
    getHousekeepingStaffCapabilities().then(value => { setLoadedStaff(value.staff); setStaffRead('done'); }).catch(() => setStaffRead('failed'));
  }
  React.useEffect(() => { loadStaff(); }, []);
  function retryStaff() { setStaffRead('retrying'); loadStaff(); }

  /** Changes the rows on screen only. */
  function showRows(list: Pending[]) {
    shown.current = { ...shown.current, list };
    setPending(list);
  }
  function noteCheck(next: Check | null) { checking.current = next; setCheck(next); }
  /** Reads again when an earlier save or discard is unsettled. True when there was one: the operator must see the result first. */
  function settleFirst() {
    setDiscardProblem(null);
    if (checking.current?.result !== 'unknown') { noteCheck(null); return false; }
    setFeedback(null);
    showStored(readStored());
    return true;
  }
  /** Shows what was read. When that is not a list, the rows stay, for reference only. */
  function showStored(stored: Stored) {
    const before = shown.current, readable = stored.state === 'list';
    const list = readable ? stored.list : before.list;
    const problem = readable || (stored.state === 'missing' && !list.length) ? null : stored;
    const has = (items: Pending[], item: Pending) => items.some(other => other.options.idempotencyKey === item.options.idempotencyKey);
    const asked = checking.current?.result === 'unknown' ? checking.current : null;
    if (asked && (readable || stored.state === 'missing')) {
      const seen = stored.list.find(item => isSameKey(item, asked.item) && isSameUpdate(item, asked.item)), there = Boolean(seen);
      if (asked.kind === 'save' && there && !asked.noteChanged) noteUnsaved.current = false;
      checking.current = { ...asked, result: there ? 'there' : 'not there', seen };
      setCheck(checking.current);
    }
    const discarded = asked?.kind === 'discard' ? [asked.item] : [];
    if (readable && before.device) setGone(named => [...named, ...before.list.filter(item => !has(list, item) && !has(named, item) && !has(discarded, item))]);
    shown.current = { list, device: problem };
    setPending(list); setDevice(problem);
  }
  const cannotRead = (stored: Stored) => stored.state === 'missing' ? 'The updates saved on this device have been cleared.' : 'The updates saved on this device cannot be read.';

  function readAgain() {
    setDiscardProblem(null);
    showStored(readStored());
    setFeedback(shown.current.device && checking.current?.result !== 'unknown' ? { tone: 'error', text: `${cannotRead(shown.current.device)} Nothing was changed.` } : null);
  }
  /** The operator gives up on a damaged list. Only what was reported as damaged is removed, never something newer. */
  function clearDamaged() {
    const stored = readStored();
    if (stored.state === 'damaged' && stored.raw === shown.current.device?.raw) {
      try { localStorage.removeItem(STORAGE_KEY); } catch { setFeedback({ tone: 'error', text: 'Not cleared. This device could not change its saved updates.' }); return; }
      const now = readStored();
      if (now.state === 'blocked') { showStored(now); setFeedback({ tone: 'error', text: 'It is not known whether the unreadable updates were cleared, because this device could not be read afterwards. Read again to check.' }); return; }
    }
    readAgain();
  }

  function discard(item: Pending) {
    const key = item.options.idempotencyKey;
    setDiscardProblem(null);
    if (checking.current?.result !== 'unknown') noteCheck(null);
    showStored(readStored());
    if (checking.current?.result === 'unknown') { setDiscardProblem({ now: 'Not discarded. The updates saved on this device cannot be read.' }); return; }
    const { outcome, stored } = editStored(list => list.some(saved => saved.options.idempotencyKey === key) ? list.filter(saved => saved.options.idempotencyKey !== key) : null);
    if (outcome === 'unknown') { showStored(stored); setFeedback(null); noteCheck({ kind: 'discard', item, result: 'unknown' }); return; }
    if (outcome === 'done') { showStored(stored); return; }
    // Cleared from the device already: only this tab's reference row is left to remove.
    if (stored.state === 'missing') { showRows(shown.current.list.filter(saved => saved.options.idempotencyKey !== key)); showStored(stored); return; }
    showStored(stored);
    setDiscardProblem(outcome === 'refused' ? { now: 'Not discarded. This device could not change its saved updates, so the update is still listed and can still be sent.', row: stored.list.find(saved => saved.options.idempotencyKey === key) }
      : { now: `Not discarded. ${cannotRead(stored)}` });
  }

  async function queue(complete: boolean) {
    const task = selectedTask; if (!task) return;
    setSendProblem(null); setDiscardProblem(null);
    if (!task.updatedAt) { setFeedback({ tone: 'error', text: 'Refresh task data before queuing an offline update.' }); return; }
    if (complete && requiresInspectionChecklist(task) && !inspected) { setFeedback({ tone: 'error', text: 'Record the room safety, cleanliness and repair checks before inspection completion.' }); return; }
    const item: Pending = { taskId, status: complete ? 'completed' : task.status, options: { assignedToId: staffId || null, notes: `${inspected && requiresInspectionChecklist(task) ? `${INSPECTION_CHECKLIST_NOTE} ` : ''}${notes}`.trim(), idempotencyKey: crypto.randomUUID(), expectedStatus: task.status, expectedUpdatedAt: task.updatedAt } };
    if (settleFirst()) return;
    // The same update saved twice conflicts with itself: accepting the first makes the second out of date. Only the latest
    // update for this task counts, so going back to an earlier choice is still saved.
    let repeated = false;
    showStored(readStored());
    const { outcome, stored } = editStored(list => {
      const previous = list.filter(saved => saved.taskId === taskId).at(-1);
      repeated = Boolean(previous && isSameUpdate(previous, item));
      return repeated ? null : [...list, item];
    }, true);
    showStored(stored);
    if (outcome === 'unusable' || outcome === 'refused') {
      setFeedback({ tone: 'error', text: `Not saved. ${outcome === 'refused' ? 'This device could not store the update.' : cannotRead(stored)} Your entries are still here.` });
      return;
    }
    // Written, but not seen to be there: neither saved nor "not saved" would be true.
    if (!repeated && !stored.list.some(saved => saved.options.idempotencyKey === item.options.idempotencyKey && isSameUpdate(saved, item))) {
      setFeedback(null);
      noteCheck({ kind: 'save', item, result: outcome === 'unknown' ? 'unknown' : 'not there' });
      return;
    }
    noteUnsaved.current = false;
    setFeedback({ tone: 'info', text: repeated ? 'This update is already saved on this device. It was not saved again.' : 'Command saved on this device. Sync to persist it to the property.' });
  }

  async function sync() {
    // Both Send buttons can fire before the disabled state is rendered.
    if (sending.current || settleFirst()) return;
    sending.current = true;
    setBusy(true); setRefused(null); setSendProblem(null); setFeedback(null);
    let confirmed = 0, skipped = 0, current: Pending | undefined, markLeft: Partial<SendProblem> = {};
    const skippedText = () => skipped ? ` ${skipped} ${skipped === 1 ? 'was not sent because it is' : 'were not sent because they are'} no longer saved on this device. Another tab may have sent or discarded ${skipped === 1 ? 'it' : 'them'}.` : '';
    const earlier = () => `${confirmed ? ` ${confirmed} earlier update${confirmed === 1 ? ' was' : 's were'} sent.` : ''}${skippedText()}`;
    const stop = (text: string, more: Partial<SendProblem> = {}) => setSendProblem({ text, ...more, rest: `${more.rest ?? ''}${earlier()}` });
    try {
      showStored(readStored());
      // Only what was on screen when Send was pressed. Updates saved elsewhere since then stay on this device.
      for (const item of pending) {
        const isItem = (saved: Pending) => saved.options.idempotencyKey === item.options.idempotencyKey;
        const room = taskLabel(item.taskId);
        let saved: Pending | undefined, mark = '', markedBefore = false;
        // Recorded before sending, so closing the page mid-send cannot leave the update looking unsent.
        const before = editStored(list => {
          saved = list.find(isItem);
          if (!saved || !isSameUpdate(saved, item) || !item.options.expectedUpdatedAt) return null;
          const marked = markSending(saved);
          mark = JSON.stringify(marked);
          markedBefore = Boolean(saved.unconfirmed);
          return list.map(candidate => isItem(candidate) ? marked : candidate);
        });
        // A mark this attempt may have left on the row is explained, not erased: another tab may rely on it.
        const notSent = (why: string) => stop(`${room} was not sent this time. ${why}${markedBefore ? ' An earlier attempt may already have been applied.' : ''}`, markedBefore || !mark ? {}
          : { item, row: JSON.parse(mark), now: ' Its row may say "May already be applied" because of this attempt, which did not go out.' });
        if (before.outcome === 'unknown') { notSent('This device could not be read after recording that it was being sent.'); return; }
        if (before.outcome !== 'done') { stop(`${room} was not sent.${before.outcome === 'refused' ? ' This device could not record that it was being sent.' : ''}`, before.outcome === 'refused' ? {} : { now: ` ${cannotRead(before.stored)}` }); return; }
        if (!saved) { skipped++; continue; }
        if (!isSameUpdate(saved, item)) { stop(`${room} was not sent. The saved update is not the one that was shown here. Review it before sending.`); return; }
        current = item;
        if (!item.options.expectedUpdatedAt) throw new Error(TOO_OLD);
        // What is on the device now, mark and all, must be exactly what is about to be sent.
        const recorded = before.stored.list.find(isItem);
        if (!recorded) { skipped++; continue; }
        if (!isSameUpdate(recorded, item)) { notSent('The saved update is no longer the one that was shown here. Review it before sending.'); return; }
        if (!recorded.unconfirmed) { stop(`${room} was not sent. This device could not record that it was being sent.`); return; }
        const result = await updateHousekeepingTaskAction(item.taskId, item.status, item.options).catch(() => null);
        if (!result || (!result.ok && NO_ANSWER.test(result.message))) {
          // The mark is already stored. Nothing is written now: the update may have been discarded since.
          const now = readStored();
          showRows(shown.current.list.map(candidate => isItem(candidate) ? { ...candidate, unconfirmed: true as const } : candidate));
          stop(`No answer came back for ${room}, so it may already have been applied. Refresh tasks to check.`, now.state === 'list' ? { item, row: now.list.find(isItem), now: ' Sending it again will not apply it twice.' } : { item, now: ` ${cannotRead(now)}` });
          return;
        }
        if (!result.ok) {
          // A stated refusal settles this attempt only: not an earlier one, nor one another tab has started since.
          const first = saved;
          const cleared = first.unconfirmed ? null : editStored(list => list.some(candidate => isItem(candidate) && JSON.stringify(candidate) === mark) ? list.map(candidate => isItem(candidate) ? first : candidate) : null);
          if (cleared && cleared.outcome !== 'done') markLeft = { row: JSON.parse(mark), now: ` ${room} may still say "May already be applied" because this device could not remove that mark. This attempt was refused.` };
          unwrapAction(result);
        }
        const after = editStored(list => list.some(candidate => isItem(candidate) && isSameUpdate(candidate, item)) ? list.filter(candidate => !isItem(candidate)) : null);
        if (after.outcome !== 'done') {
          // The server recognises an update it has already applied, so sending the leftover copy again is safe.
          const but = `The update for ${room} was sent, but `;
          if (after.outcome === 'refused') stop(`${but}this device could not remove its saved copy`, { item, row: after.stored.list.find(isItem), now: ', so it is still listed. Sending it again will not apply it twice', rest: '.' });
          else if (after.outcome === 'unknown') stop(`${but}this device could not be read afterwards`, { item, now: ', so it is not known whether its saved copy was removed. Sending it again will not apply it twice', rest: '.' });
          else stop(`${but}sending stopped there.`, { item, now: ` ${cannotRead(after.stored)}` });
          confirmed++; return;
        }
        confirmed++;
        showRows(shown.current.list.filter(candidate => !isItem(candidate)));
      }
      const end = readStored(), left = end.list.length;
      setFeedback(!skipped && !left && end.state === 'list' ? { tone: 'success', text: 'All saved updates were sent.' }
        : { tone: 'info', text: `${confirmed} update${confirmed === 1 ? ' was' : 's were'} sent.${skippedText()}${left ? ` ${left} saved in another tab ${left === 1 ? 'is' : 'are'} still on this device.` : ''}${end.state === 'list' ? '' : ` ${cannotRead(end)}`}` });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Sending failed.';
      const now = readStored(), listed = now.list.some(saved => saved.options.idempotencyKey === current?.options.idempotencyKey);
      if (current && listed) setRefused({ key: current.options.idempotencyKey, reason });
      setSendProblem({ text: `${reason}${earlier()}${now.state === 'list' ? ' The remaining updates stay on this device.' : ''}${current && !listed ? ` Sending stopped at ${taskLabel(current.taskId)}${now.state === 'list' ? ', which is no longer saved here' : ''}.` : ''}`, ...(now.state === 'list' ? markLeft : { now: ` ${cannotRead(now)}` }) });
    } finally {
      sending.current = false;
      showStored(readStored());
      setBusy(false);
      // Also when sending stopped partway: the updates already accepted, here or in another tab, have changed their tasks.
      if (confirmed || skipped) onRefresh();
    }
  }

  // The staff list can be loading, unavailable, or no longer include the assignee. Without an option of their own the
  // picker would read "Unassigned" while still saving them.
  const unlistedAssignee = selectedTask?.assignedTo && !dispatchStaff.some(person => person.id === currentAssigneeId) ? selectedTask.assignedTo : null;
  // A newer staff list can also lack the person just chosen here; the same applies to them.
  const unlistedChoice = selectedTask && staffId && staffId !== unlistedAssignee?.id && !dispatchStaff.some(person => person.id === staffId);
  // A saved update holds only its task's ID; the room comes from the loaded tasks. Without it, say why. The ID stays as a
  // reference so that two such updates can still be told apart.
  const taskLabel = (id: string) => {
    const task = tasks.find(item => item.id === id);
    return task ? `Room ${task.room?.roomNumber || '—'} · ${humanize(task.taskType)}`
      : `${tasksRead === 'loading' ? 'Room still loading' : tasksRead === 'failed' ? 'Room could not be loaded' : 'Room unknown, task not in the current list'} (task reference ${id})`;
  };
  // One task can have several saved updates; who each one assigns, and its notes, are what tell them apart.
  const updateDetails = ({ options }: Pending) => {
    const assignee = [...dispatchStaff, ...staff, ...tasks.map(task => task.assignedTo)].find(person => person?.id === options.assignedToId);
    return [options.assignedToId ? `Assign to ${assignee?.name || 'staff member (name unavailable)'}` : 'Unassigned', options.notes].filter(Boolean).join(' · ');
  };

  const untriedText = (count: number) => count ? `${count} later update${count === 1 ? ' has' : 's have'} not been tried. ` : '';
  const refusedMark = refused?.reason === TOO_OLD ? 'Too old to send' : 'Refused when last sent';
  const refusedAdvice = refused?.reason === TOO_OLD || CONFLICT.test(refused?.reason ?? '')
    ? 'Sending this saved copy again cannot succeed. Refresh tasks and review the task first. Then discard this copy, and enter the update again if it is still needed.'
    : 'Refresh tasks and review the task and the reason before sending again. Discard this copy only if it is no longer needed.';
  // Built from the list as it is now, so the message never points to a row that has been discarded.
  const refusedIndex = pending.findIndex(item => item.options.idempotencyKey === refused?.key);
  // Everything below that speaks of one saved update is checked against the list as last read, by key and content. Another tab
  // may since have sent, discarded or replaced it, and the row then on screen is not the one that was meant.
  const onDevice = !device ? pending : device.state === 'missing' ? [] : null;
  const isStill = (row?: Pending) => Boolean(row && onDevice?.some(item => isExactly(item, row)));
  const holds = ({ row }: { row?: Pending }) => row ? isStill(row) : !onDevice || Boolean(device);
  const problemNow = sendProblem && holds(sendProblem) ? sendProblem.now ?? '' : '';
  const problemGone = sendProblem?.item && onDevice && !onDevice.some(item => isSameKey(item, sendProblem.item!)) ? ` It is no longer saved on this device: ${updateDetails(sendProblem.item)}.` : '';
  const problemText = sendProblem && `${sendProblem.text}${problemNow}${sendProblem.rest ?? ''}${problemGone}`;
  const shownProblem: Feedback = !problemText || (refused && refusedIndex < 0) ? null
    : { tone: 'error', text: refused ? `${problemText} Sending stopped at ${taskLabel(pending[refusedIndex].taskId)}. ${untriedText(pending.length - refusedIndex - 1)}What to do is shown on its row below.` : problemText };
  const checkHolds = check && (check.result === 'unknown' || (check.result === 'there' ? isStill(check.seen)
    : onDevice && !onDevice.some(item => isSameKey(item, check.item) && (check.kind === 'discard' || isSameUpdate(item, check.item)))));
  const checkAdvice = check?.seen?.unconfirmed ? 'It may already have been applied. Refresh tasks to check before changing it.'
    : pending.some(item => item.taskId === check?.item.taskId && !isSameKey(item, check.item)) ? 'It is not the only one saved for this task. Review them below before changing anything.'
      : 'Nothing else was saved. If you want something different for this task, discard it first, then save again.';
  const checkFeedback: Feedback = !check || !checkHolds ? null : (label => check.result === 'unknown'
    ? { tone: 'error', text: `It is not known whether this update was ${check.kind === 'save' ? 'saved' : 'discarded'}, because this device could not be read afterwards: ${label}.${check.kind === 'save' ? ' Your entries are still here.' : ''} Read again before saving or sending anything.` }
    : check.kind === 'save'
      ? check.result === 'there'
        ? { tone: 'info', text: `This update is saved on this device after all: ${label}. ${checkAdvice}` }
        : { tone: 'error', text: `This update is not on this device now as you entered it: ${label}. Another tab may have sent, discarded or changed it. Refresh tasks to check, and save again if it is still needed.` }
      : { tone: check.result === 'there' ? 'error' : 'info', text: check.result === 'there' ? `This update was not discarded and is still listed: ${label}.` : `This update is no longer on this device: ${label}.` })(`${taskLabel(check.item.taskId)} · ${humanize(check.item.status)} · ${updateDetails(check.item)}`);
  const unconfirmedCount = pending.filter(item => item.unconfirmed).length;

  return (
    <div className="space-y-5">
      {device ? (
        <Callout
          role="alert"
          tone="danger"
          title={device.state === 'missing' ? 'Updates on this device have been cleared' : 'Updates on this device cannot be read'}
          action={<span className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={readAgain}><RefreshCw aria-hidden="true" />Read again</Button>
            {device.state === 'damaged' ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={clearDamaged}><Trash2 aria-hidden="true" />Clear unreadable updates</Button> : null}
          </span>}
        >
          {device.state === 'missing' ? 'The rows below are no longer saved and will not be sent. Refresh tasks to check what has been applied, then enter what is still needed again. Discard a row once it is dealt with.'
            : `Nothing can be saved, sent or discarded until they can be read.${pending.length ? ' The rows below are from the last time they were, and may have been sent or discarded in another tab since.' : ''}${device.state === 'damaged' ? ' If reading again does not help, refresh tasks to check what has been applied, clear the unreadable updates, and enter what is still needed again. Clearing cannot be undone.' : ''}`}
        </Callout>
      ) : null}

      {gone.length ? (
        <Callout
          role="status"
          tone="warning"
          title={`${gone.length} update${gone.length === 1 ? '' : 's'} shown here before ${gone.length === 1 ? 'is' : 'are'} no longer saved on this device`}
          action={<Button type="button" size="sm" variant="outline" onClick={() => setGone([])}>Dismiss</Button>}
        >
          <ul>{gone.map(item => <li key={item.options.idempotencyKey}>{`${taskLabel(item.taskId)} · ${humanize(item.status)} · ${updateDetails(item)}${item.unconfirmed ? ' · may already be applied' : ''}`}</li>)}</ul>
          Another tab may have sent or discarded them. Refresh tasks to check, and enter what is still needed again.
        </Callout>
      ) : null}

      {pending.length ? (
        <Callout
          tone="warning"
          title={device ? `${pending.length} update${pending.length === 1 ? '' : 's'} shown for reference` : `${pending.length} update${pending.length === 1 ? '' : 's'} saved on this device${unconfirmedCount ? '' : ' only'}`}
          action={<Button size="sm" disabled={busy} onClick={sync}><CloudUpload aria-hidden="true" />{busy ? 'Sending…' : 'Send now'}</Button>}
        >
          {unconfirmedCount ? `${unconfirmedCount} may already have been applied. Refresh tasks to check; discarding an update here does not undo it.` : device ? 'Sending checks again first, and sends only what is still saved on this device.' : 'Other staff cannot see these updates until you send them.'}
        </Callout>
      ) : null}

      {(staffRead === 'failed' || staffRead === 'retrying') && !dispatchStaff.length ? (
        <Callout role="alert" tone="danger" title="The staff list could not be loaded" action={<Button type="button" size="sm" variant="outline" disabled={staffRead === 'retrying'} onClick={retryStaff}><RefreshCw aria-hidden="true" />{staffRead === 'retrying' ? 'Loading staff…' : 'Load staff again'}</Button>}>
          Tasks cannot be assigned to anyone new until it loads. Your entries are still here.
        </Callout>
      ) : null}

      {tasksRead !== 'done' || !openTasks.length ? (
        <p role="status" className="text-sm text-muted-foreground">
          {tasksRead === 'loading' ? 'Loading tasks…' : tasksRead === 'failed'
            ? 'Tasks could not be refreshed. Use Refresh tasks to try again.' : 'No open tasks.'}
          {tasksRead !== 'done' && openTasks.length ? ' Showing the last loaded tasks.' : null}
        </p>
      ) : null}
      <FormGrid columns={3}>
        <Field label="Open task" htmlFor="dispatch-task">
          <NativeSelect id="dispatch-task" aria-label="Housekeeping task" value={taskId} onChange={event => {
            const next = event.target.value;
            if (next === taskId) return;
            // Switch the whole draft together. A save can precede the revision effect.
            noteUnsaved.current = false;
            setNotes('');
            setInspected(false);
            if (checking.current?.result !== 'unknown') noteCheck(null);
            else checking.current.noteChanged = true;
            setSendProblem(null);
            setDiscardProblem(null);
            setTaskId(next);
            setStaffId(tasks.find(task => task.id === next)?.assignedTo?.id || '');
          }}>
            <option value="">Select open task</option>
            {openTasks.map(task => <option key={task.id} value={task.id}>Room {task.room?.roomNumber} · {humanize(task.taskType)} · {humanize(task.status)}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Assign to" htmlFor="dispatch-staff">
          <NativeSelect id="dispatch-staff" aria-label="Assigned housekeeping staff" value={staffId} onChange={event => setStaffId(event.target.value)}>
            <option value="">Unassigned</option>
            {unlistedAssignee ? <option value={unlistedAssignee.id}>{unlistedAssignee.name || 'Name unavailable'} (current assignee)</option> : null}
            {unlistedChoice ? <option value={staffId}>Selected staff member (no longer listed)</option> : null}
            {dispatchStaff.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Notes" htmlFor="dispatch-notes" optional>
          <FieldInput id="dispatch-notes" aria-label="Inspection or dispatch notes" placeholder="Inspection, discrepancy or dispatch notes" value={notes} onChange={event => { if (checking.current) checking.current.noteChanged = true; noteUnsaved.current = Boolean(event.target.value.trim()); setNotes(event.target.value); }} />
        </Field>
      </FormGrid>
      <CheckboxField checked={inspected} onChange={setInspected} label="Cleanliness, safety and repairs checked" description="Required before completing an inspection task." />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || !selectedTask} onClick={() => queue(false)}><ListPlus aria-hidden="true" />Save assignment</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !selectedTask} onClick={() => queue(true)}><ListPlus aria-hidden="true" />Mark complete</Button>
        <Button type="button" size="sm" disabled={busy || !pending.length} onClick={sync}><CloudUpload aria-hidden="true" />Send {pending.length} saved</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { if (staffRead === 'failed') retryStaff(); onRefresh(); }}><RefreshCw aria-hidden="true" />Refresh tasks</Button>
      </div>
      <ActionMessage feedback={shownProblem} />
      <ActionMessage feedback={checkFeedback} />
      <ActionMessage feedback={discardProblem && holds(discardProblem) ? { tone: 'error', text: discardProblem.now } : null} />
      <ActionMessage feedback={feedback} />

      {pending.length ? (
        <ul className="divide-y rounded-lg border">
          {pending.map((item, index) => (
            <li key={item.options.idempotencyKey} className="flex flex-col gap-2 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{taskLabel(item.taskId)}</span>
                <StatusPill kind="task" value={item.options.expectedStatus} />
                <span className="text-muted-foreground" aria-hidden="true">→</span>
                <StatusPill kind="task" value={item.status} />
                <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{updateDetails(item)}</span>
                {item.unconfirmed ? <StatusPill tone="warning" label="May already be applied" /> : null}
                {item.options.idempotencyKey === refused?.key ? <>
                  <StatusPill tone="danger" label={refusedMark} />
                  <span className="basis-full text-muted-foreground">{`${refused.reason === TOO_OLD ? '' : `Reason: ${refused.reason} `}${refusedAdvice} ${untriedText(pending.length - index - 1)}`.trim()}</span>
                </> : null}
              </span>
              <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Discard update: ${taskLabel(item.taskId)} · ${humanize(item.status)} · ${updateDetails(item)}${item.options.idempotencyKey === refused?.key ? ` · ${refusedMark.toLowerCase()}` : ''}${item.unconfirmed ? ' · may already be applied' : ''}`} onClick={() => discard(item)}><Trash2 aria-hidden="true" />Discard</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <FormNote>Updates stay on this device until you send them. Each one is checked against the task's current status when it is sent.</FormNote>
    </div>
  );
}
