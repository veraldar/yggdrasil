// Every call to the brain goes through the door (lib/oc.ts doorHeaders). Without it the brain takes
// the app for a local agent: an incognito root vanishes from the phone's lists and its rules answer
// 403. This reads the source, so a new call without the header fails here before anyone taps it.
//   node --test lib/brain-door.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** the only places that may say where the brain is */
const DEFINES_THE_BASE = ['lib/oc.ts', 'app/api/session/route.ts'];
/** the brain's address used for words, not for a call: file → the function it is written for */
const ONLY_SAID = { 'lib/oc-watchdog.ts': 'diag' };
/** a brain port written out in a text for an agent to read, never called */
const PORT_IN_PROSE = ['lib/fixit-client.ts'];

function walk(dir, out = []) {
  for (const e of readdirSync(path.join(APP, dir), { withFileTypes: true })) {
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}
const SOURCES = [
  ...walk('app'),
  ...walk('lib'),
  ...walk('components'),
  ...readdirSync(APP).filter(
    (n) => /\.(ts|mjs|js)$/.test(n) && !/^(playwright|eslint|next\.config|next-env)/.test(n)
  ),
];

const isDoorCall = (n) =>
  ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'doorHeaders';
const has = (node, pred) => pred(node) || !!ts.forEachChild(node, (c) => has(c, pred) || undefined);

/** a cast or brackets around an argument change nothing about what is sent */
function bare(n) {
  while (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n))
    n = n.expression;
  return n;
}

/** a spread that visibly cannot bring its own `headers`: an object written out, or a choice of two */
function harmless(n) {
  n = bare(n);
  if (ts.isConditionalExpression(n)) return harmless(n.whenTrue) && harmless(n.whenFalse);
  return (
    ts.isObjectLiteralExpression(n) &&
    n.properties.every((p) => p.name && p.name.getText() !== 'headers')
  );
}

/** an options object whose headers carry the door, with nothing spread over them afterwards */
function carriesTheDoor(arg) {
  arg = bare(arg);
  if (!ts.isObjectLiteralExpression(arg)) return false;
  const at = arg.properties.findIndex((p) => p.name && p.name.getText() === 'headers');
  if (at < 0) return false;
  const over = (p) => ts.isSpreadAssignment(p) && !harmless(p.expression);
  if (arg.properties.slice(at + 1).some(over)) return false;
  const p = arg.properties[at];
  return ts.isPropertyAssignment(p) && has(p.initializer, isDoorCall);
}

/** what is wrong with one source file, one line each */
export function doorless(file, source) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const wrong = [];
  const line = (n) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const visit = (n) => {
    if (n.getText() === 'process.env.OPENCODE_URL' && !DEFINES_THE_BASE.includes(file))
      wrong.push(`${line(n)} reads OPENCODE_URL itself: call the brain through lib/oc.ts`);
    if (
      (ts.isStringLiteralLike(n) || ts.isTemplateHead(n)) &&
      /(127\.0\.0\.1|localhost):(4096|4101)/.test(n.text) &&
      !DEFINES_THE_BASE.includes(file) &&
      !PORT_IN_PROSE.includes(file)
    )
      wrong.push(`${line(n)} writes the brain’s address out`);
    if (ts.isIdentifier(n) && n.text === 'OC') {
      const p = n.parent;
      const named = ts.isImportSpecifier(p) || (ts.isVariableDeclaration(p) && p.name === n);
      if (!named) {
        // the nearest call that takes the address as (part of) an argument
        let at = n;
        while (at.parent && !(ts.isCallExpression(at.parent) && at.parent.arguments.includes(at)))
          at = at.parent;
        const call = at.parent;
        const said = call && ONLY_SAID[file] === call.expression.getText();
        if (!call) wrong.push(`${line(n)} hands the brain’s address on outside a call`);
        else if (!said && !call.arguments.some(carriesTheDoor))
          wrong.push(`${line(n)} calls the brain without doorHeaders()`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return wrong;
}

test('every brain call in the app carries the door', () => {
  const wrong = SOURCES.flatMap((f) => doorless(f, readFileSync(path.join(APP, f), 'utf8')));
  assert.deepEqual(wrong, []);
});

test('the scan sees the calls there are', () => {
  const uses = SOURCES.filter((f) => /\$\{OC\}/.test(readFileSync(path.join(APP, f), 'utf8')));
  assert.ok(uses.length >= 15, `only ${uses.length} files call the brain: is the scan looking?`);
});

test('a call without the door is caught, however it is written', () => {
  const head = "import { OC, doorHeaders } from '@/lib/oc';\n";
  const bad = [
    'fetch(`${OC}/root`);',
    "fetch(`${OC}/root`, { cache: 'no-store' });",
    "fetch(OC + '/root', { headers: { 'Content-Type': 'application/json' } });",
    'undiciFetch(`${OC}/root`, { headers: doorHeaders(), ...init });',
    'fetch(`${OC}/root`, { headers: doorHeaders(), ...(a ? {} : { headers: {} }) });',
    'fetch(`${OC}/root`, { headers: init.headers });',
    'const url = `${OC}/root`; fetch(url, { headers: doorHeaders() });',
    "const brain = process.env.OPENCODE_URL || ''; fetch(brain);",
    "fetch('http://127.0.0.1:4101/root');",
  ];
  for (const src of bad) assert.notDeepEqual(doorless('lib/new.ts', head + src), [], src);
  const good = [
    'fetch(`${OC}/root`, { headers: doorHeaders() });',
    'fetch(`${OC}/root`, { ...init, headers: { ...doorHeaders(), ...(init?.headers || {}) } });',
    'httpRequest(`${OC}/event`, { headers: { Accept: "x", ...doorHeaders() } }, on);',
    'fetch(`${OC}/x`, { headers: doorHeaders(), ...(b === undefined ? {} : { body: b }) });',
    'undiciFetch(`${OC}/x`, { headers: doorHeaders() } as RequestInit);',
  ];
  for (const src of good) assert.deepEqual(doorless('lib/new.ts', head + src), [], src);
});

test('every brain call of the voice agent carries the door', () => {
  execFileSync('python3', ['-B', path.join(APP, 'voice', 'test_brain_door.py')], { stdio: 'pipe' });
});
