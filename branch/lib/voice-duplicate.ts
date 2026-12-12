/** One phone can hold two live pages on the same voice room (a second tab, the PWA and a browser
 *  window, a page restored after a switch). The room identity is per session, so the LiveKit
 *  server lets the NEWEST join win and kicks the other with DisconnectReason.DUPLICATE_IDENTITY.
 *  A kicked page that self-heals joins again and kicks the winner back: live 12-09 06:17:51-55 two
 *  pages on /session/main took turns for 4 s, and the owner's tap landed mid-join, got kicked
 *  20 ms after "signal connected" and waited out "signal timeout (12s)".
 *
 *  A page that was displaced does not reconnect by itself: another page owns the room now, and
 *  the next tap or hold here joins again on purpose. No imports: it runs under `node --test`. */

/** livekit protocol DisconnectReason.DUPLICATE_IDENTITY */
export const DUPLICATE_IDENTITY = 2;

/** was the room taken over by another page with the same identity? */
export const displaced = (reason: unknown): boolean => reason === DUPLICATE_IDENTITY;
