"""decide.py — the first pass: a decision model reads the owner's message before the coordinator does.

One short call (no thinking, JSON, about a second) settles three things: is it clear what the message is about, does the
coordinator answer or hand over work, and does it think short or long. `apply` puts that into the coordinator's request:
the thinking budget, and a note at the end of the newest user message, so the server's prompt cache stays good.
replay.py runs it as the arm `<level>+first`. The examples are made up: no message of the owner's is in here.
"""
import re

SYS = """You are the first pass in front of a coordinator. The owner of a software project wrote a message, fast, with typos, sometimes by voice. You decide how the coordinator handles it; you never answer it.
The coordinator only talks: every piece of work is done by sessions it hands work to. It sees the conversation and the list of open sessions.
Answer with JSON only: {"context":"...","next":"...","think":"..."}

context: does the text below show what the message is about?
- clear: the message says it itself (it names the thing, or links it), or the conversation just before shows what "it", "that", "yes", "the second one" stands for.
- missing: the message points at something ("the other one", "change it back", "yes", "and for the mac?") and nothing below shows what.

next: what the coordinator does.
- answer: they want to know, not to have something done. Every question about how things are ("done?", "status on the export?", "is the invoice page its own project?", "who is on it?", "why did it stop?", "is it possible to ...?"), also with a link in front of it or a typo in it; doubt ("I don't know if this is better"); a remark or a correction. Nothing is built or changed. When it could be either, it is answer.
- delegate: they want something done. An instruction ("make it shorter", "ask the lead to ..."), a "yes" or "go" to something proposed below, a wish ("it should also show ..."), and every report that something is broken, slow, missing or ugly ("the list is empty", "login takes forever", "the button does nothing"): a report is a request to fix it.
- With context missing, next is always answer: the coordinator looks it up or asks what is meant, and starts nothing.

think
- long: three or more separate requests or questions in one message, or a choice between options that must be weighed.
- short: everything else.

Examples
"the export button does nothing since this morning" -> {"context":"clear","next":"delegate","think":"short"}
"is the export finished?" -> {"context":"clear","next":"answer","think":"short"}
"https://host.example/invoice.html released to everyone?" -> {"context":"clear","next":"answer","think":"short"}
"it should also show the date" (the conversation is about the invoice page) -> {"context":"clear","next":"delegate","think":"short"}
"yes do that one" (nothing before it) -> {"context":"missing","next":"answer","think":"short"}"""

BUDGET = {'short': 300, 'long': 1024}
NOTE = {
    'answer': 'First pass: the owner wants to know something and orders no work. Answer from what you see, or look it up. Start no work and send no session an order.',
    'delegate': 'First pass: the owner orders work. Hand it to a session in this turn.',
    'missing': 'First pass: what this message points at is not in view. Look for it once. If that does not settle it, ask one short question that names the likeliest meanings. Start no work, and pass nothing on as the owner\'s word.',
}


def context(before):
    """The last four messages, as the decision model sees them."""
    who = lambda r, t: 'Assistant' if r == 'assistant' else 'System' if t.startswith('[') else 'Owner'  # '[' = a session's post
    return '\n'.join(f'{who(r, t)}: {t[:350]}' for r, t in before[-4:])


def body(model, msg, ctx):
    return {'model': model, 'max_tokens': 50, 'temperature': 0, 'reasoning_effort': 'off', 'messages': [
        {'role': 'system', 'content': SYS},
        {'role': 'user', 'content': 'Conversation just before:\n' + (ctx or '(nothing)') + "\n\nThe owner's new message:\n" + msg}]}


def parse(t):
    """The decision, or None when the answer cannot be read: then the turn runs as if there were no first pass."""
    f = lambda k, a, b: next(iter(re.findall(rf'"{k}"\s*:\s*"({a}|{b})"', t)), None)
    d = {'context': f('context', 'clear', 'missing'), 'next': f('next', 'answer', 'delegate'), 'think': f('think', 'short', 'long') or 'short'}
    if not d['context'] or not d['next']: return None
    if d['context'] == 'missing': d['next'] = 'answer'
    return d


def apply(req, d):
    """Puts the decision into the coordinator's request."""
    req['thinking_budget'] = BUDGET[d['think']]
    m = next(m for m in reversed(req['messages']) if m['role'] == 'user')
    note = '\n\n[' + NOTE['missing' if d['context'] == 'missing' else d['next']] + ']'
    m['content'] = m['content'] + note if isinstance(m['content'], str) else m['content'] + [{'type': 'text', 'text': note}]
