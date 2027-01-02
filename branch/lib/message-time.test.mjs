// R0102-22: the chat shows when a message was written, the same before and after the app let it go.
// Run: node --test lib/message-time.test.mjs
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/components/'))
      return next(new URL(`../${spec.slice(2)}.tsx`, import.meta.url).href, ctx);
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (/^next\/\w+$/.test(spec)) return next(`${spec}.js`, ctx);
    if (/^\.\/[\w-]+$/.test(spec) && /\/branch\/lib\//.test(ctx.parentURL ?? '')) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!/(\.tsx|\/lib\/(pinned|p2p)\.ts)$/.test(url)) return next(url, ctx);
    const { outputText: source } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: 99 },
    });
    return { format: 'module', source, shortCircuit: true };
  },
});
const { SessionMessage } = await import('../components/session-message.tsx');
const stamp = (m) =>
  /<time>([^<]*)<\/time>/.exec(
    renderToStaticMarkup(createElement(SessionMessage, { m: { role: 'user', text: 'later', images: [], ...m } }))
  )?.[1];

test('a message that was held back keeps the time it had while it waited', () => {
  const wrote = Date.UTC(2027, 0, 1, 15, 44);
  const letGo = Date.UTC(2027, 0, 1, 15, 59);
  const waiting = stamp({ time: wrote, queued: true });
  assert.ok(waiting);
  assert.equal(stamp({ time: letGo, written: wrote }), waiting);
  assert.notEqual(stamp({ time: letGo }), waiting, 'one sent at once: the time it was sent');
});
