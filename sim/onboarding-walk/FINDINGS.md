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
