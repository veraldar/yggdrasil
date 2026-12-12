'use client';

import { useEffect, useRef, useState } from 'react';
import { type ThumbTicket, thumbQueue } from '@/lib/thumb-queue';

/** A frame that loads only near the screen, through the page's one queue (thumbQueue: 4 frames
 *  loading at a time). `mounted` turns true when the host comes within `rootMargin` of the screen
 *  and a slot is free; it stays true after. A host scrolled past before its turn leaves the queue.
 *  Call `finish` from the frame's onLoad/onError to free the slot.
 *
 *  The gallery's thumbnails (artifacts-screen) and the chat's inline html previews (session-message)
 *  both use it. The chat mounted every frame at once: on 12-08 12:13 MAIN showed 23 frames, nine of
 *  one page that names 150 pictures, and their reads spent the phone's request budget in seconds
 *  (the voice token then answered 429). */
export function useQueuedMount<T extends HTMLElement>(rootMargin = '120px 0px') {
  const hostRef = useRef<T | null>(null);
  const ticketRef = useRef<ThumbTicket | null>(null);
  const grantedRef = useRef(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (mounted) return;
    const el = hostRef.current;
    const enqueue = () => {
      if (ticketRef.current || grantedRef.current) return;
      ticketRef.current = thumbQueue.request(() => {
        grantedRef.current = true;
        setMounted(true);
      });
    };
    const dequeue = () => {
      if (!ticketRef.current || grantedRef.current) return;
      ticketRef.current.cancel();
      ticketRef.current = null;
    };
    if (!el || typeof IntersectionObserver === 'undefined') {
      enqueue();
      return dequeue;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) enqueue();
        else dequeue();
      },
      { rootMargin }
    );
    io.observe(el);
    return () => {
      io.disconnect();
      dequeue();
    };
  }, [mounted, rootMargin]);

  useEffect(() => {
    return () => {
      ticketRef.current?.cancel();
      ticketRef.current = null;
    };
  }, []);

  const finish = () => {
    ticketRef.current?.done();
    ticketRef.current = null;
  };

  return { hostRef, mounted, finish };
}
