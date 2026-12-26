// Time to first sound, this app beside another build of it (V11): the first byte of the answer to one short reply, each
// app asked in turn, every ask later than the 5 s the root's choice is kept. node first-sound.mjs <app> <other app> [rounds]
import './guard.cjs';
const [app, other, rounds = '20'] = process.argv.slice(2);
const first = async (base, body) => {
  const t0 = performance.now();
  const r = await fetch(`${base}/api/tts/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const rd = r.body.getReader();
  await rd.read();
  const ms = performance.now() - t0;
  while (!(await rd.read()).done);
  return ms;
};
const got = { other: [], home: [], root: [] };
const text = 'The build is green.';
await Promise.all([first(app, { text, lang: 'en' }), first(other, { text, lang: 'en' })]); // both warm
for (let i = 0; i < Number(rounds); i++) {
  await new Promise((r) => setTimeout(r, 5_100));
  const arms = [['other', other, {}], [i % 2 ? 'home' : 'root', app, i % 2 ? {} : { root: 'lab' }]];
  for (const [k, base, x] of i % 4 < 2 ? arms : arms.reverse()) got[k].push(await first(base, { text, lang: 'en', frames: true, ...x }));
}
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
const line = Object.fromEntries(Object.entries(got).map(([k, a]) => [k, { n: a.length, median: +med(a).toFixed(1), max: +Math.max(...a).toFixed(1) }]));
const worse = +(med([...got.home, ...got.root]) - med(got.other)).toFixed(1);
console.log(JSON.stringify({ ...line, worse }));
console.log(`== FIRST SOUND: ${worse <= 30 ? 'GREEN' : 'RED'} (${worse} ms more at the median, 30 allowed)`);
process.exit(worse <= 30 ? 0 : 1);
