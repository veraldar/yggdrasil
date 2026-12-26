import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneLine } from './one-line.ts';

test('one-line: a message becomes one plain line', () => {
  assert.equal(oneLine('**Also live.** A file goes up in `half a minute`.\n\nNext line.'), 'Also live. A file goes up in half a minute. Next line.');
  assert.equal(oneLine('## Title\n- first\n- second\n1. third'), 'Title first second third');
  assert.equal(oneLine('see [the page](https://x.test/a_b) ![pic](/p.png)'), 'see the page pic');
  assert.equal(oneLine('before\n```js\nconst a = 1;\n```\nafter'), 'before after');
  assert.equal(oneLine('| a | b |\n|---|---|\n| 1 | 2 |\ndone'), 'done');
  assert.equal(oneLine('snake_case stays, 2 * 3 too'), 'snake_case stays, 2 * 3 too');
});

test('one-line: a code block only = nothing; a long text is cut', () => {
  assert.equal(oneLine('```\nx\n```'), '');
  assert.equal(oneLine('```\nunclosed'), '');
  assert.equal(oneLine('word '.repeat(100)).length <= 200, true);
});
