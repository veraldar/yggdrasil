"""Slice 2 of the conversation spec — ON HOLD (architect verdict 12-24): W3 "send?" on the card, O4 the rest of a
talked-over reply. The code is kept on the branch but is NOT wired: it runs only when DUPLEX_SLICE2=1 is in the agent's
environment (the rigs set it) AND the phone has it on too (lib/slice2.ts). It is not behind "new": a phone on "new"
gets none of it. W5 (the question wait) was dropped; T2 (the tone) lives on the phone (lib/tone.ts).
"""
from __future__ import annotations

import os

W3_QUIET_S = 8.0  # words unsent after this much quiet: the card asks "send?" (silently)
# a whole utterance that answers the "send?" card
SEND_ANSWERS = {"yes", "yeah", "yep", "yup", "sure", "send", "send it", "go ahead", "ok send it", "okay send it",
                "yes send it", "yes please", "please send it", "oui", "envoie", "envoie le"}


def enabled() -> bool:
    return os.environ.get("DUPLEX_SLICE2", "").strip() == "1"
