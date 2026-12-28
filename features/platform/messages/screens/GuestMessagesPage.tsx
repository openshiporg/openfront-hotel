'use client';

import React from 'react';
import { Inbox, Mail, Phone, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { PlatformPage } from '@/features/platform/components/PlatformPage';
import { Panel } from '@/features/platform/components/Surface';
import { WorkspaceEmpty, WorkspaceError, WorkspaceLoading } from '@/features/platform/components/WorkspaceControls';
import { formatDateTime, humanize } from '@/features/platform/lib/format';
import { getGuestMessages } from '../actions';

type GuestMessage = {
  id: string; reference: string; receivedAt: string; guestName: string; replyTo: string; phone: string;
  subject: string; message: string;
};
type Workspace = { messages: GuestMessage[] };

// The server returns at most this many, newest first.
const SHOWN_LIMIT = 100;

/** The address exactly as typed: "?", "&", "#", "%" or "," in it must not add or change recipients. */
const mailAddress = (address: string) => address.split('@').map(encodeURIComponent).join('@');

/** One number to dial, without an extension or a second number run into it. Empty when there is no clear number. */
function dialable(phone: string) {
  const number = phone.split(/ext|x|#|\/|,|;|\bor\b/i)[0].replace(/[^+\d]/g, '');
  return /^\+?\d{3,15}$/.test(number) ? number : '';
}

/** Contact inquiries from the storefront, readable by the front desk without the audit model view. */
export default function GuestMessagesPage() {
  const [data, setData] = React.useState<Workspace | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);

  const latestRead = React.useRef(0);
  const load = React.useCallback(async () => {
    const read = ++latestRead.current;
    setLoading(true); setError(null);
    try {
      const result = await getGuestMessages() as Workspace;
      if (read === latestRead.current) setData(result);
    } catch (cause) {
      if (read === latestRead.current) setError(cause instanceof Error ? cause.message : 'Guest messages could not be loaded.');
    } finally {
      if (read === latestRead.current) setLoading(false);
    }
  }, []);
  React.useEffect(() => {
    void load();
    return () => { latestRead.current++; };
  }, [load]);

  const refresh = <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw aria-hidden="true" />Refresh</Button>;
  return (
    <PlatformPage title="Guest Messages" description="Questions guests send from the contact page. Reply from your own email or phone." actions={refresh}>
      {loading && !data ? <WorkspaceLoading label="Loading guest messages" rows={4} />
        : error && !data?.messages.length ? <WorkspaceError message={error} onRetry={() => void load()} title="Guest messages unavailable" />
        : data ? <div className="space-y-4">
          {error ? <WorkspaceError message={error} onRetry={() => void load()} title="These messages may be out of date" /> : null}
          {data.messages.length === 0 ? <div className="rounded-lg border bg-card"><WorkspaceEmpty icon={Inbox} title="No guest messages yet" description="Messages sent from the storefront contact page will appear here." /></div>
            : data.messages.map(message => <Panel key={message.id} className="p-4 sm:p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold">{message.guestName || 'Guest'} <span className="font-normal text-muted-foreground">· {humanize(message.subject || 'general')}</span></p>
                  <p className="text-xs text-muted-foreground">Received {formatDateTime(message.receivedAt)} · Reference <span className="font-mono">{message.reference}</span></p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {message.replyTo ? <Button size="sm" variant="outline" asChild><a aria-label={`Reply by email for message ${message.reference}`} href={`mailto:${mailAddress(message.replyTo)}?subject=${encodeURIComponent(`Re: your message to the property (${message.reference})`)}`}><Mail aria-hidden="true" />Reply by email</a></Button> : null}
                  {dialable(message.phone) ? <Button size="sm" variant="ghost" asChild><a aria-label={`Call for message ${message.reference}`} href={`tel:${dialable(message.phone)}`}><Phone aria-hidden="true" />Call</a></Button> : null}
                </div>
              </div>
              <p className="mt-3 whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-sm leading-6">{message.message}</p>
              <p className="mt-2 text-xs text-muted-foreground">{message.replyTo ? <>From <span className="break-all">{message.replyTo}</span>{message.phone ? ` · ${message.phone}` : ''}</> : null}</p>
            </Panel>)}
          {data.messages.length >= SHOWN_LIMIT ? <p className="text-xs text-muted-foreground">Only the {SHOWN_LIMIT} most recent messages are shown.</p> : null}
        </div> : null}
    </PlatformPage>
  );
}
