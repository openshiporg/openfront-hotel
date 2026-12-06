import type { RoomImage } from '@/lib/types';
import { imageUrl } from '@/lib/hotel-storefront';

export interface Photo { id: string; src: string; alt: string; caption?: string | null }

export function roomPhotos(images: RoomImage[], roomName: string): Photo[] {
  return images.map((image, index) => ({ id: image.id || String(index), src: imageUrl(image), alt: image.altText || `${roomName}, photograph ${index + 1}`, caption: image.caption }));
}

const WIDTHS = [640, 828, 1200, 1920];

/**
 * Right-sized copies of a photograph that ships with the site, through the built-in image
 * resizer. Uploaded photographs carry a signed address that changes on every read, so they
 * are served as stored.
 */
export function sized(src: string, sizes: string): { src: string; srcSet?: string; sizes?: string } {
  if (!src.startsWith('/') || src.startsWith('//') || src.endsWith('.svg')) return { src };
  const at = (width: number) => `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=75`;
  return { src: at(1200), srcSet: WIDTHS.map(width => `${at(width)} ${width}w`).join(', '), sizes };
}
