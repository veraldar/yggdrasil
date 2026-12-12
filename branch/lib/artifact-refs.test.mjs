// Artifact reference parsing for inline chat previews and their open (full screen, in place) affordance.
// Run: node --test lib/artifact-refs.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { artifactName, artifactRefs, openLabel } = await import('./artifact-refs.ts');

test('extracts html, md, text, pdf, and audio refs with clean names', () => {
  const msg = [
    'See /api/artifact/mockup.html and [report](/api/artifact/report.md).',
    'Logs: /api/artifact/build.log, paper: /api/artifact/spec.pdf, clip: /api/artifact/note.mp3!',
  ].join('\n');

  assert.deepEqual(artifactRefs(msg), [
    { src: '/api/artifact/mockup.html', kind: 'html', name: 'mockup.html' },
    { src: '/api/artifact/report.md', kind: 'md', name: 'report.md' },
    { src: '/api/artifact/build.log', kind: 'text', name: 'build.log' },
    { src: '/api/artifact/spec.pdf', kind: 'pdf', name: 'spec.pdf' },
    { src: '/api/artifact/note.mp3', kind: 'audio', name: 'note.mp3' },
  ]);
});

test('preserves query params (remote root) while stripping trailing sentence punctuation', () => {
  const msg = 'From lab: /api/artifact/plan.md?root=lab&session=ses_42.';
  assert.deepEqual(artifactRefs(msg), [
    { src: '/api/artifact/plan.md?root=lab&session=ses_42', kind: 'md', name: 'plan.md' },
  ]);
  assert.equal(artifactName('/api/artifact/plan.md?root=lab&session=ses_42'), 'plan.md');
});

test('deduplicates repeated links and ignores markdown images (Streamdown draws them) or unsupported types', () => {
  const msg = [
    '![shot](/api/artifact/shot.png)',
    '/api/artifact/bin.exe',
    '/api/artifact/page.html',
    '[again](/api/artifact/page.html)',
  ].join('\n');

  assert.deepEqual(artifactRefs(msg), [
    { src: '/api/artifact/page.html', kind: 'html', name: 'page.html' },
  ]);
});

test('a LINKED image or film shows in the chat (owner 12-02: "png in session should display")', () => {
  const msg = [
    'here it is [ljoolq-claim-qr-2.png](/api/artifact/ljoolq-claim-qr-2.png)',
    'and /api/artifact/photo.JPG, the logo /api/artifact/mark.svg, a film /api/artifact/site-film-tree.mp4',
    'drawn already: ![qr](/api/artifact/drawn.png) — and once more as a link [qr](/api/artifact/drawn.png)',
  ].join('\n');
  assert.deepEqual(artifactRefs(msg), [
    { src: '/api/artifact/ljoolq-claim-qr-2.png', kind: 'image', name: 'ljoolq-claim-qr-2.png' },
    { src: '/api/artifact/photo.JPG', kind: 'image', name: 'photo.JPG' },
    { src: '/api/artifact/mark.svg', kind: 'image', name: 'mark.svg' },
    { src: '/api/artifact/site-film-tree.mp4', kind: 'video', name: 'site-film-tree.mp4' },
  ]);
});

test('openLabel matches the artifacts gallery corner key naming — it opens in place, so no "new tab"', () => {
  assert.equal(openLabel('report.md'), 'open report.md');
  assert.equal(openLabel('demo-v2.html'), 'open demo-v2.html');
});
