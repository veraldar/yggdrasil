"""The gate of replay.py can go red: each rule on made-up turns, one thing changed at a time. pytest, no model."""
import replay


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
