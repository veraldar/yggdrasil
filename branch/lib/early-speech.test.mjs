// Early-start speech: what is left to say, and the queue. Run: node --test lib/early-speech.test.mjs
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    return next(spec, ctx);
  },
});
const { restAfter, EarlyReply, shape } = await import('./early-speech.ts');

// ---- restAfter: the finished reply minus the sentences already said, matched after the same shaping

test('R1 the finished reply starts with what was said: the rest is the tail', () => {
  const r = restAfter('All green. The deploy is done.', 'All green. The deploy is done. Next I will check the logs.');
  assert.equal(r.how, 'exact');
  assert.equal(r.text, 'Next I will check the logs.');
});

test('R2 markdown, tags and case do not break the match', () => {
  const r = restAfter('**All green.** [proud] Shipped it!', 'All green. Shipped it! Then the rest.');
  assert.equal(r.how, 'exact');
  assert.equal(r.text, 'Then the rest.');
});

test('R3 the brain shaped the stored reply (dash → "to", an offer dropped): the last words anchor it', () => {
  const said = 'Pages 3–5 are done. I fixed the loader. If you want more, just ask.';
  const stored = 'Pages 3 to 5 are done. I fixed the loader. Now the tests run.';
  const r = restAfter('Pages 3–5 are done. I fixed the loader.', stored);
  assert.equal(r.how, 'anchor');
  assert.equal(r.text, 'Now the tests run.');
  void said;
});

test('R4 everything was said: nothing is left', () => {
  const r = restAfter('One. Two.', 'One. Two.');
  assert.equal(r.text, '');
  assert.equal(restAfter('One. Two. Three.', 'One. Two.').how, 'covered'); // the brain cut it shorter
  assert.equal(restAfter('One. Two. Three.', 'One. Two.').text, '');
});

test('R5 not found at all: the whole reply is said — never lost', () => {
  const r = restAfter('Something the stored reply does not hold at all.', 'A completely different answer, said later.');
  assert.equal(r.how, 'none');
  assert.equal(r.text, 'A completely different answer, said later.');
});

test('R6 the feeling plan of the finished reply: never in the words, its cues land on the rest', () => {
  const final = 'All green. But the deploy failed, so I will fix it tonight.\n\n<feel>\ncalm\n"the deploy failed": frustrated\n"fix it tonight": determined\n</feel>';
  const r = restAfter('All green.', final);
  assert.equal(r.text, 'But the deploy failed, so I will fix it tonight.');
  assert.ok(!/feel|calm|frustrated/.test(r.text));
  const emos = r.cues.map((c) => [r.text.slice(c.charStart, c.charStart + 6), c.emo]);
  assert.ok(r.cues.length >= 1 && r.cues.every((c) => c.charStart >= 0 && c.charStart < r.text.length), JSON.stringify(emos));
  assert.ok(r.cues.some((c) => c.emo === 'determined'), JSON.stringify(r.cues));
});

test('R6b the feeling in force where the rest begins carries over to its first word', () => {
  const final = 'All green. The deploy failed and then I fixed it.\n\n<feel>\ncalm\n"The deploy failed": frustrated\n</feel>';
  const r = restAfter('All green. The deploy failed', final); // the early part ends inside the frustrated stretch
  assert.ok(r.cues.length >= 1 && r.cues[0].charStart === 0, JSON.stringify(r.cues));
});

test('R7 a repeated sentence is not mistaken: the boundary is where the said words end, nearest to their length', () => {
  const r = restAfter('Okay. Done with that one.', 'Okay. Done with that one. Okay. Done with the next one.');
  assert.equal(r.text, 'Okay. Done with the next one.');
});

// ---- the controller

function rig() {
  const log = [];
  const deck = {
    spoken: [],
    prefetched: [],
    busy: false,
    speak(u) {
      this.spoken.push(u.text);
      this.busy = true;
      return shape(u.text).text.length > 0;
    },
    prefetch(u) {
      this.prefetched.push(u.text);
    },
    idle() {
      return !this.busy;
    },
    changed() {},
    log(m) {
      log.push(m);
    },
  };
  const er = new EarlyReply(deck);
  const end = (natural = true) => {
    deck.busy = false;
    er.deckEnded(natural);
  };
  return { er, deck, log, end };
}

test('C1 the first sentence goes to the deck at once; the next is frozen and its audio asked for ahead', () => {
  const { er, deck } = rig();
  er.feed('t', 1, 'First sentence.', false);
  assert.deepEqual(deck.spoken, ['First sentence.']);
  er.feed('t', 2, 'Second sentence.', false);
  assert.deepEqual(deck.prefetched, ['Second sentence.']);
  er.feed('t', 3, 'Third sentence.', false);
  assert.deepEqual(deck.spoken, ['First sentence.']); // one unit at a time
});

test('C2 units follow each other; the run ends; only the rest is said — once', () => {
  const { er, deck, end } = rig();
  er.feed('t', 1, 'First sentence.', false);
  er.feed('t', 2, 'Second sentence.', false);
  const r = er.finish('First sentence. Second sentence. And the tail.', 7);
  assert.equal(r.text, 'And the tail.');
  end(); // unit 1 played
  assert.deepEqual(deck.spoken, ['First sentence.', 'Second sentence.']);
  end();
  assert.deepEqual(deck.spoken, ['First sentence.', 'Second sentence.', 'And the tail.']);
  assert.equal(er.complete(), false); // the tail is still playing
  end();
  assert.equal(er.complete(), true);
  assert.equal(deck.spoken.join(' '), 'First sentence. Second sentence. And the tail.'); // no repeat, no loss
});

test('C3 the run ends before the first unit is over: the rest queues behind it', () => {
  const { er, deck, end } = rig();
  er.feed('t', 1, 'Only this was early.', false);
  er.finish('Only this was early. Then more words.', 1);
  assert.deepEqual(deck.spoken, ['Only this was early.']);
  end();
  assert.deepEqual(deck.spoken, ['Only this was early.', 'Then more words.']);
});

test('C4 a stop ends it: nothing queued is said afterwards, and the finished reply adds nothing', () => {
  const { er, deck, end } = rig();
  er.feed('t', 1, 'One.', false);
  er.feed('t', 2, 'Two.', false);
  end(false); // the owner stopped the deck
  assert.equal(er.dead, true);
  assert.equal(er.busy(), false);
  assert.equal(er.finish('One. Two. Three.', 1), null);
  assert.deepEqual(deck.spoken, ['One.']);
});

test('C5 sentences out of order wait for the gap; a sentence that never came is said at the end', () => {
  const { er, deck, end } = rig();
  er.feed('t', 2, 'Second.', false); // seq 1 is late
  assert.deepEqual(deck.spoken, []);
  er.feed('t', 1, 'First.', false); // the gap is closed: both go in one unit, in order
  assert.deepEqual(deck.spoken, ['First. Second.']);
  er.feed('t', 4, 'Fourth.', false); // seq 3 never arrives
  const r = er.finish('First. Second. Third. Fourth. Fifth.', 1);
  // `said` stops at the gap: "Third. Fourth. Fifth." are all still to say, in order, once
  assert.equal(r.text, 'Third. Fourth. Fifth.');
  end();
  assert.equal(deck.spoken.join(' '), 'First. Second. Third. Fourth. Fifth.');
});

test('C6 a turn with no early sentence is not "active": the full path speaks it', () => {
  const { er } = rig();
  assert.equal(er.active(), false);
  er.feed('t', 1, '', true); // only "done"
  assert.equal(er.active(), false);
});

test('C7 a new turn while the last reply is still being said waits; once it is over it starts clean', () => {
  const { er, deck, end } = rig();
  er.feed('a', 1, 'Old reply.', false);
  er.finish('Old reply.', 1);
  assert.equal(er.feed('b', 1, 'New reply.', false), false); // refused: the old one is on the deck
  end();
  assert.equal(er.busy(), false);
  assert.equal(er.feed('b', 1, 'New reply.', false), true);
  assert.deepEqual(deck.spoken, ['Old reply.', 'New reply.']);
});

test('C10 a reply said to its end whose finished text was never matched does not block the next turn (R1231-27)', () => {
  const { er, deck, end } = rig();
  er.feed('a', 1, 'They did not take.', false);
  er.feed('a', 2, 'The rule asks for a name.', false);
  er.feed('a', 3, '', true);
  assert.equal(er.feed('b', 1, 'Two of them are leads.', false), false, 'still being said: the next turn waits');
  end();
  assert.equal(er.feed('b', 1, 'Two of them are leads.', false), false, 'its second unit is on the deck');
  end(); // all of it was said; finish() never came (the page missed the end of the run)
  assert.equal(er.finished, false);
  assert.equal(er.feed('b', 1, 'Two of them are leads.', false), true);
  assert.deepEqual(deck.spoken, ['They did not take.', 'The rule asks for a name.', 'Two of them are leads.']);
});

test('C8 a unit with nothing to say (a bare tag) is skipped, not left playing', () => {
  const { er, deck } = rig();
  er.feed('t', 1, '[calm]', false);
  assert.deepEqual(deck.spoken, []); // nothing started: no deck unit to wait for
  er.feed('t', 2, 'Real words.', false);
  assert.deepEqual(deck.spoken, ['Real words.']);
});

test('C9 a deck that replaced our unit (another voice took it) ends the early reply', () => {
  const { er, end } = rig();
  er.feed('t', 1, 'Mine.', false);
  end(false);
  assert.equal(er.dead, true);
});
