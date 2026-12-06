'use client';

import NextLink from 'next/link';
import { useRouter } from 'next/navigation';

type Props = React.ComponentProps<typeof NextLink>;

/**
 * Storefront link. A page carries dozens of links, and loading every one of them the moment
 * it scrolls into view costs the guest's connection and the server a full page render each.
 * This one loads its page when the guest points at it, focuses it or touches it.
 */
export default function IntentLink({ href, onPointerEnter, onFocus, onTouchStart, ...props }: Props) {
  const router = useRouter();
  const warm = () => { if (typeof href === 'string' && href.startsWith('/')) router.prefetch(href); };
  return <NextLink
    href={href}
    prefetch={false}
    onPointerEnter={event => { warm(); onPointerEnter?.(event); }}
    onFocus={event => { warm(); onFocus?.(event); }}
    onTouchStart={event => { warm(); onTouchStart?.(event); }}
    {...props}
  />;
}
