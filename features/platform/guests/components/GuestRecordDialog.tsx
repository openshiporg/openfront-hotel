'use client';

import React from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ActionMessage, Field, FieldInput, FieldTextarea, FormGrid, type Feedback } from '@/features/platform/components/Form';
import { updateGuestProfileAction } from '../actions';
import type { Guest } from './GuestProfile';

export type GuestRecordField = 'firstName' | 'lastName' | 'email' | 'phone' | 'company' | 'address1' | 'address2' | 'city' | 'state' | 'postalCode' | 'country' | 'specialNotes';
export type GuestRecordChange = Partial<Record<GuestRecordField, string>>;
/** Two guests can share a name; the email tells them apart. */
export const guestLabel = (guest: Guest) => [`${guest.firstName || ''} ${guest.lastName || ''}`.trim() || 'Unnamed guest', guest.email].filter(Boolean).join(' · ');
const CONTACT_FIELDS: Array<{ field: GuestRecordField; label: string; type?: string; autoComplete?: string; optional?: boolean }> = [
  { field: 'firstName', label: 'First name', autoComplete: 'off' },
  { field: 'lastName', label: 'Last name', autoComplete: 'off' },
  { field: 'email', label: 'Email', type: 'email', autoComplete: 'off' },
  { field: 'phone', label: 'Phone', type: 'tel', autoComplete: 'off', optional: true },
  { field: 'company', label: 'Company', optional: true },
  { field: 'address1', label: 'Address', optional: true },
  { field: 'address2', label: 'Address line 2', optional: true },
  { field: 'city', label: 'City', optional: true },
  { field: 'state', label: 'State or region', optional: true },
  { field: 'postalCode', label: 'Postal code', optional: true },
  { field: 'country', label: 'Country', optional: true },
];

/** Edit a guest's contact details and service notes in place ("notes" mode shows only the notes). */
export function GuestRecordDialog({ guest, mode, onClose, onSaved }: { guest: Guest; mode: 'record' | 'notes' | null; onClose: () => void; onSaved: (changed: GuestRecordChange) => void }) {
  const [form, setForm] = React.useState<Record<GuestRecordField, string>>(() => initial(guest));
  // The record as it was when the form opened. Only what staff changed since is sent, and a reload of the profile does not touch the form.
  const [start, setStart] = React.useState(form);
  const [openedAs, setOpenedAs] = React.useState<typeof mode>(null);
  const [saving, setSaving] = React.useState(false);
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  if (mode !== openedAs) {
    setOpenedAs(mode);
    if (mode) { const record = initial(guest); setForm(record); setStart(record); setFeedback(null); }
  }
  // Staff can open another guest while this one is being saved; a failure must still reach them.
  const onScreen = React.useRef(true);
  React.useEffect(() => { onScreen.current = true; return () => { onScreen.current = false; }; }, []);
  const fail = (text: string) => {
    setFeedback({ tone: 'error', text });
    if (!onScreen.current) toast.error('Guest record not saved', { description: `${guestLabel(guest)}: ${text}` });
  };

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true); setFeedback(null);
    try {
      const changed: GuestRecordChange = Object.fromEntries((Object.keys(form) as GuestRecordField[])
        .filter(field => (mode === 'notes' ? field === 'specialNotes' : true) && form[field] !== start[field])
        .map(field => [field, form[field]]));
      if (Object.keys(changed).length) {
        const response = await updateGuestProfileAction(guest.id, changed);
        if (!response.ok) { fail(response.message); return; }
      }
      onSaved(changed);
    } catch {
      fail('No answer came back, so this may have been saved. Save again to be sure.');
    } finally {
      setSaving(false);
    }
  }

  return <Dialog open={mode !== null} onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{mode === 'notes' ? 'Service notes' : 'Edit guest record'}</DialogTitle>
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{guestLabel(guest)}</p>
        <DialogDescription>{mode === 'notes' ? 'Preferences and service context the team should see before this guest arrives.' : 'Contact details and service notes. Identity documents and consent are managed in Guest governance.'}</DialogDescription>
      </DialogHeader>
      <form onSubmit={save} className="space-y-5">
        {mode === 'record' && <FormGrid columns={2}>
          {CONTACT_FIELDS.map(item => <Field key={item.field} label={item.label} htmlFor={`guest-${item.field}`} optional={item.optional}>
            <FieldInput id={`guest-${item.field}`} type={item.type || 'text'} autoComplete={item.autoComplete} required={!item.optional} value={form[item.field]} onChange={event => setForm(previous => ({ ...previous, [item.field]: event.target.value }))} />
          </Field>)}
        </FormGrid>}
        <Field label="Service notes" htmlFor="guest-specialNotes" optional>
          <FieldTextarea id="guest-specialNotes" rows={mode === 'notes' ? 8 : 4} maxLength={4000} autoFocus={mode === 'notes'} value={form.specialNotes} onChange={event => setForm(previous => ({ ...previous, specialNotes: event.target.value }))} />
        </Field>
        <ActionMessage feedback={feedback} />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function initial(guest: Guest): Record<GuestRecordField, string> {
  const value = (field: GuestRecordField) => String((guest as any)[field] || '');
  return { firstName: value('firstName'), lastName: value('lastName'), email: value('email'), phone: value('phone'), company: value('company'), address1: value('address1'), address2: value('address2'), city: value('city'), state: value('state'), postalCode: value('postalCode'), country: value('country'), specialNotes: value('specialNotes') };
}
