"""decide.py — the first pass: a decision model reads the owner's message before the coordinator does.

One short call (no thinking, JSON, about a second) settles three things: is it clear what the message is about, does the
coordinator answer or hand over work, and does it think short or long. `apply` puts that into the coordinator's request:
the thinking budget, and a note at the end of the newest user message, so the server's prompt cache stays good.
replay.py runs it as the arm `<level>+first`. The examples are made up: no message of the owner's is in here.
"""
import os
import re

with open(os.path.dirname(os.path.abspath(__file__)) + '/../../root/src/first_pass.txt') as f: SYS = f.read()  # the brain's own prompt (first_pass.rs)

BUDGET = {'short': 300, 'long': 1024}
NOTE = {
    'answer': 'First pass: this looks like a question, a remark or a correction. Then answer it from what you see and start nothing; a fact you do not have: send a session to look, or ask the session that knows. If it does ask for work, or says yes or go to something, hand it to a session in this turn.',
    # every verdict here is the model's guess; where the brain's word rule sees an order too it says "the owner orders work"
    'delegate': 'First pass: this may ask for work, say yes or go to something, or report something broken. If it does, hand it to a session in this turn. If it is a question, a remark or a correction, answer it and start nothing.',
    'missing': 'First pass: what this message points at is not in view. Look for it once in the sessions and their cards. If that does not settle it, ask one short question that names the likeliest meanings. Start no work, and pass nothing on as the owner\'s word.',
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
    req['thinking_budget'] = max(BUDGET[d['think']], req.get('thinking_budget') or 0)  # `medium+first`: short is medium there
    m = next(m for m in reversed(req['messages']) if m['role'] == 'user')
    note = '\n\n[' + NOTE['missing' if d['context'] == 'missing' else d['next']] + ']'
    m['content'] = m['content'] + note if isinstance(m['content'], str) else m['content'] + [{'type': 'text', 'text': note}]
