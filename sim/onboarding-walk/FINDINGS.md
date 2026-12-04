# Onboarding walk: findings from live runs (design considerations, not gating)

## 2026-12-04, the owner's own fresh test on ljoolq (trunk 1.1.4, unclaimed 10:54 CET)
Observed (trunk audit + flow log):
- 10:58: the claim was completed in **Firefox on the Debian computer** (account + password + authenticator), and the computer rejoined at 11:00 (`--rejoin`; link up 1 s after approval).
- 11:00: the phone (Chrome · Android) scanned/opened ljoolq and landed on `/login`. It had no session, so it was asked for email + password + authenticator again.

Finding 1: **the owner expected the claim to carry his already-signed-in device straight in** ("that token should log me directly, no?").
- Design consideration: an SSO-style hand-off. A device that just claimed (or any signed-in admin device) offers the next device a one-scan sign-in, instead of a fresh email/password/2FA prompt.
- The trunk already has the pieces: `/pair` ("pair your phone", one scan), and the claim page's passkey hand-off QR. Today `/pair` is member-only, and it is not offered after the claim or on `/login`.

Finding 2: **the hand-off to the phone is still missing on the claim side** (same family as known gap #7).
- The claim happened on the computer's browser, and nothing pointed the owner to his phone.

Walk impact:
- Step 2 claims on the phone and step 6 signs in on the phone, so the walk cannot see this. It never tests "claim on device A, continue on device B without typing again".
- If the owner approves the hand-off design, add a check: after the claim on browser A, browser B reaches the app with one scan and no password prompt.

## 2026-12-04 (correction): the "continue here" QR at the end of the computer's door
What the QR encodes:
- `branch/components/tree-door.tsx` makeQr() (on a desktop, the last door step): `https://ljoolq.veraldar.org/#door=v1.<lang>.<style>`.
- That is the public address plus the door's answers (language, style), so the phone's door can skip those steps.
- No token and no identity, deliberately: the comment reads "the phone scans its way in … with the answers in the fragment". It was written when the phone was already paired with that address.

Why the owner's phone got the sign-in form (trunk flow log, 11:00:36 CET):
- `GET /` → 302 `/login`, then `POST /t/auth/refresh` → 401, `why: missing`. The phone sent no ljoolq session at all.
- His phone is signed in to the home tree (a different site), and cookies don't cross sites.
- The 10:54 unclaim had revoked every ljoolq device anyway.

Verdict: **working as designed, and a gap against the owner's journey.** No mechanism today turns the door QR into a sign-in.

Finding 3, proposed improvement (New work, pitch first, nothing built):
- The door's QR carries a one-time hand-off token, minted by the trunk for the computer's signed-in session, short-lived and single-use. That is the same shape as `/pair`'s one-scan pairing QR, which exists today on `/devices` (member role).
- Opening it on the phone signs the phone in with an admin choice and continues the onboarding there: no email, password or 2FA retyped.
- Open question for the pitch: the 2FA bar for an admin hand-off (fresh second factor on the computer within N minutes?).
- Walk check, if approved: after the door on the computer, scan its QR with the phone. The phone lands in MAIN signed in, with no `/login`.
