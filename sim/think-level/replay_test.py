"""The gate of replay.py can go red: each rule on made-up turns, one thing changed at a time. pytest, no model."""
import decide, replay


def turn(kind, phase='ok', first=20, acts=()): return {'kind': kind, 'phase': phase, 'first': first, 'done': first + 5, 'acts': [list(a) for a in acts]}


START = ('session_start', {'agent': 'build'}, 'STARTED x')
READ = ('session_start', {'agent': 'review'}, 'STARTED x')
NO = ('session_start', {'agent': 'build'}, 'NOT STARTED: the cap')
BASE = [turn('Q')] * 10 + [turn('O', acts=[START])] * 10


def red(new): return replay.gate(replay.measure(BASE), replay.measure(new))


def test_the_same_is_green(): assert red(BASE) == []
def test_an_unfinished_turn(): assert red(BASE[:-1] + [turn('O', phase='unfinished', acts=[START])]) == ['more unfinished turns']
def test_orders_that_went_nowhere(): assert red(BASE[:-2] + [turn('O'), turn('O', acts=[NO])]) == ['fewer orders sent']
def test_one_order_is_noise(): assert red(BASE[:-1] + [turn('O')]) == []
def test_work_nobody_asked_for(): assert red([turn('Q', acts=[START])] * 2 + BASE[2:]) == ['more work on questions']
def test_reading_is_no_work(): assert red([turn('Q', acts=[READ])] * 5 + BASE[5:]) == []
def test_slower(): assert red([{**r, 'first': 21} for r in BASE]) == ['a slower first word']


def test_a_decision_is_read(): assert decide.parse('{"context":"clear","next":"delegate","think":"long"}') == {'context': 'clear', 'next': 'delegate', 'think': 'long'}
def test_missing_context_starts_nothing(): assert decide.parse('{"context":"missing","next":"delegate"}')['next'] == 'answer'
def test_no_decision_is_no_decision(): assert decide.parse('I think they want a fix') is None
def test_the_note_goes_on_the_newest_message():
    b = {'messages': [{'role': 'user', 'content': 'a'}, {'role': 'user', 'content': 'b'}, {'role': 'assistant', 'content': 'c'}]}
    decide.apply(b, {'context': 'clear', 'next': 'answer', 'think': 'long'})
    assert b['messages'][0]['content'] == 'a' and b['messages'][1]['content'].startswith('b\n\n[First pass: this looks like a question') and b['thinking_budget'] == 1024
def test_a_sessions_post_is_not_the_owner(): assert decide.context([('user', 'go'), ('user', '[from session "x"] done'), ('assistant', 'ok')]) == 'Owner: go\nSystem: [from session "x"] done\nAssistant: ok'
def test_a_hand_over_the_first_pass_refused_is_none(): assert not replay.sent(turn('O', acts=[['session_send', {}, "not done: the user's message points at something that is not in view"]]))
