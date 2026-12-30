/**
 * Proxy to the opencode server (127.0.0.1:4096) — the single source of truth
 * for sessions. Keeps opencode unexposed; the phone only ever talks to this.
 *
 * Routes:
 *   GET    /api/session                 → enriched session list (title + preview, cached 60s)
 *   POST   /api/session                 → {name, root?, agent?, engine?} create session (title =
 *                                          name; `root`: on that computer — a proxy of it here,
 *                                          card.root; `agent` the role, `engine` what runs it)
 *                                          {attach: {id, cwd}} continue a Claude Code session
 *   GET    /api/session/[id]/messages   → transcript
 *   POST   /api/session/[id]/prompt     → {text, images?: string[](dataURL), files?: {name, content}[]}
 *   DELETE /api/session/[id]            → delete
 */
import { NextResponse } from 'next/server';
import { engineOf } from '@/lib/agents';
import type { Runs } from '@/lib/card';
import { chatText } from '@/lib/feel-plan';
import { plainLine } from '@/lib/plain-marks';
import { cleanRefs } from '@/lib/file-ref';
import { FixError, KEY_RE, createBriefed, sweepOrphans } from '@/lib/fixit';
import { idem } from '@/lib/idem';
import { doorHeaders } from '@/lib/oc';
import { bustCache, getCache, setCache, sharedBuild } from '@/lib/oc-cache';
import { isRunLive } from '@/lib/oc-live';
import { STALL_MS, ensureWatchdog, lastEventAt } from '@/lib/oc-watchdog';
import { PENDING_TTL_MS } from '@/lib/pending-ttl';
import { ROOT_NAME } from '@/lib/roots';
import { runState } from '@/lib/run-state';
import { LIST_MAX, pickListed, plainPreview, subtreeAt } from '@/lib/session-list-pick';
import { isAside, isOwners, readRowInTime, textOf } from '@/lib/session-row-read';
import { slugify } from '@/lib/slug';
import { MAIN_SLUG } from '@/lib/tree-first';

export const dynamic = 'force-dynamic';

const OC = process.env.OPENCODE_URL || 'http://127.0.0.1:4096';

/** the brain, for lib/fixit (it reads statuses itself). With the door's word: a "fix this" brief
 *  carries the owner's send key, and the brain keeps that key only on a call that comes through the
 *  door (12-26: without it the brief was "a local script", and the next app deploy was refused) */
const oc = (path: string, init?: RequestInit) =>
  fetch(`${OC}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...doorHeaders(), ...(init?.headers || {}) },
    signal: init?.signal ?? AbortSignal.timeout(20_000),
  });

async function ocFetchH(path: string, init?: RequestInit) {
  const r = await fetch(`${OC}${path}`, {
    ...init,
    // the phone's call: without the door the brain leaves an incognito root's sessions out
    headers: { 'Content-Type': 'application/json', ...doorHeaders(), ...(init?.headers || {}) },
  });
  if (!r.ok) throw new Error(`brain ${r.status} on ${path}`); // OC is the root brain (see lib/oc.ts)
  return { data: await r.json(), headers: r.headers };
}

/** a list build slower than this says so in app.log (12-26: 36 s builds, and no line about them) */
const SLOW_BUILD_MS = 1_000;

/** a brain session info, as far as this list reads it */
type BrainSession = {
  id: string;
  title?: string;
  parentID?: string | null;
  time?: { created?: number; updated?: number; user?: number };
  state?: Parameters<typeof runState>[0];
  agent?: unknown;
  engine?: unknown;
  card?: unknown;
  archived?: unknown;
  harness?: unknown;
  runs?: unknown;
  remote?: unknown;
};

/** root-coord tree fields off a brain session info — absent on opencode */
function treeFields(s: {
  agent?: unknown;
  engine?: unknown;
  card?: unknown;
  archived?: unknown;
  harness?: unknown;
  runs?: unknown;
}) {
  const h =
    s.harness && typeof s.harness === 'object' ? (s.harness as Record<string, unknown>) : null;
  // what effectively runs it, as the brain says (12-01): a proxy of another root's MAIN is its
  // coordinator, never this root's stand-in role or engine; after a fallback, who served
  const runs = s.runs && typeof s.runs === 'object' ? (s.runs as Runs) : null;
  return {
    // the role (the badge); the brain keeps the field name `agent`
    agent: runs?.role || s.agent || null,
    // what runs it (the grey word): root · claude · antigravity · copilot · opencode · codex
    engine: runs ? runs.engine || null : engineOf(s),
    runs,
    // the owner's own terminal conversation continued here: its kind (badge [TRM]), else null
    harness: h && h.attached === true && typeof h.kind === 'string' ? h.kind : null,
    card: s.card && typeof s.card === 'object' ? s.card : null,
    archived: s.archived === true,
  };
}

/** a list row from the brain's session info alone: its transcript could not be read */
function plainRow(s: BrainSession, preview: string) {
  const rs = runState(s.state, isRunLive(s.id), false, 0, STALL_MS);
  return {
    id: s.id,
    title: s.title || s.id,
    parentId: s.parentID || null,
    ...treeFields(s),
    updated: s.time?.updated || 0,
    userAt: s.time?.user || s.time?.created || 0,
    preview,
    lastRole: '',
    lastHasQ: false,
    lastAt: 0,
    msgs: 0,
    pending: rs.state === 'working',
    state: rs.state,
    stateReason: rs.reason,
    stateSource: rs.source,
  };
}

export async function GET() {
  try {
    // arms the opencode event stream (idempotent, one per process): its
    // busts keep this list's working dots live for voice runs, which never
    // pass through this proxy's run tracker
    ensureWatchdog();
    // empty fix sessions the two-step "fix this" left behind (11-28, 11-29): closed, at most
    // once every ten minutes, never in the list's way
    void sweepOrphans(oc).then((ids) => {
      if (ids.length) {
        console.log(`[fixit] closed ${ids.length} empty fix session(s): ${ids.join(' ')}`);
        bustCache();
      }
    });
    // one build at a time, shared by every poll that comes while it runs (lib/oc-cache.ts)
    return NextResponse.json(getCache() ?? (await sharedBuild(buildList)));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

async function buildList(gen: number) {
  const t0 = Date.now();
  const sessions = (await ocFetchH('/session')).data as BrainSession[];
  const listMs = Date.now() - t0;
  // at most LIST_MAX rows, picked by retention tier — a lead is the last one the limit drops
  // (lib/session-list-pick); MAIN and other roots' MAINs always ride along
  const listed = pickListed(sessions, LIST_MAX, isRunLive);
  // each row's topic time over the whole list, the sub-sessions left out included
  const famAt = subtreeAt(sessions);
  // enrich with last-message preview (LAN-local, fast; cached 60s)
  const enriched = await Promise.all(
    listed.map(async (s) => {
      try {
        // NOTE: /messages (plural) is the SPA catch-all HTML page, not an
        // API — r.json() throws and every session silently enriched empty
        const { all, total } = await readRowInTime(ocFetchH, s.id, !!s.remote);
        // the line said at a voice switch (C3) is no reply: never unread, never "replied", never
        // the run's state (the brain appends it while a run may still go); nor is a roll-up
        const msgs = all.filter((m) => !isAside(m));
        const last = [...msgs].reverse().find((m) => textOf(m.parts));
        // the owner's own newest message orders the list (owner 11-17): a reply, a report or
        // another session's message never moves a session up (the brain's owner_at)
        const mine = [...msgs].reverse().find(isOwners);
        const userAt = mine?.info?.time?.created || s.time?.user || s.time?.created || 0;
        const lastRole = last?.info?.role || '';
        // the words only: no feel plan (lib/feel-plan.ts), no mark in brackets (lib/plain-marks.ts)
        const by = lastRole !== 'user' ? 'agent' : last && isOwners(last) ? 'owner' : 'machine';
        const lastText = plainLine(chatText(textOf(last?.parts)), by);
        // mid-run detection on the RAW last message (may be a tool-only
        // step with no text): user msg last, or assistant step still
        // streaming (no completed time) — a run is in flight even when a
        // text reply already landed mid-run (restart wiped the live map)
        const lastRaw = msgs[msgs.length - 1];
        const rawRole = lastRaw?.info?.role || lastRaw?.role || '';
        const rawCreated = lastRaw?.info?.time?.created || 0;
        const midRun =
          rawRole === 'user' || (rawRole === 'assistant' && !lastRaw?.info?.time?.completed);
        // herdr triad (§1.1/§1.2): the brain's declaration first, then the
        // proxy's in-flight record, the detector only for a brain that
        // declares nothing (lib/run-state). UI chips ride the next build.
        const rs = runState(
          s.state,
          isRunLive(s.id),
          midRun && rawCreated > Date.now() - PENDING_TTL_MS,
          lastEventAt(s.id),
          STALL_MS
        );
        return {
          id: s.id,
          title: s.title || s.id,
          // sub-sessions (created by an agent task inside another session)
          // carry the parent link — the home list nests them under it
          parentId: s.parentID || null,
          // root-coord: the brain's card (status/headline/needs) for the
          // sessions it manages, and closed ones (hidden behind a toggle)
          ...treeFields(s),
          updated: s.time?.updated || 0,
          userAt,
          // the newest owner-side time anywhere in its sub-tree (lib/session-list-pick subtreeAt)
          topicAt: Math.max(userAt, famAt.get(s.id) || 0),
          preview: lastText.slice(0, 80),
          lastRole,
          // full-text question check — the client only sees an 80-char
          // preview, which usually cuts off before the actual questions
          lastHasQ: lastText.includes('?'),
          // when the last visible message landed — the client compares it
          // against its local read marks to badge unread replies
          lastAt: last?.info?.time?.created || 0,
          // how much transcript this session holds — surfaced on the
          // delete-undo toast so a fat session announces itself while
          // it can still be restored
          msgs: total,
          // awaiting an answer: a run is live right now (definitive, tracked
          // in-flight by the proxy — survives restarts via disk), or the
          // transcript itself shows a run in flight AND it's fresh —
          // aborted/failed prompts stay that way forever and must not pin
          // the session as thinking. A brain-declared run counts too (voice
          // runs never pass the proxy)
          pending:
            rs.state === 'working' ||
            isRunLive(s.id) ||
            (midRun && rawCreated > Date.now() - PENDING_TTL_MS),
          state: rs.state,
          stateReason: rs.reason,
          stateSource: rs.source,
        };
      } catch {
        // its transcript failed: the brain's own info, its last headline as the preview
        return { ...plainRow(s, plainPreview(s.card)), topicAt: famAt.get(s.id) || 0 };
      }
    })
  );
  enriched.sort((a, b) => (b.userAt || 0) - (a.userAt || 0));
  // never pin an empty list: a transient opencode scope/failure window must
  // not get cached as "no sessions" — the next poll retries instead
  if (enriched.length) setCache(enriched, gen);
  const ms = Date.now() - t0;
  if (ms >= SLOW_BUILD_MS) {
    console.log(
      `[slow] ${new Date().toISOString()} session list built in ${ms}ms: ` +
        `the brain's list ${listMs}ms, ${listed.length} transcripts ${ms - listMs}ms`
    );
  }
  return enriched;
}

async function post(req: Request) {
  try {
    const body = await req.json();
    // continue a terminal's conversation here: {attach: {kind, id, cwd, title?}} → THE bifrost
    // session on it (the same conversation both ways; the brain returns the one that exists,
    // picks the agent for the harness, checks the id and the folder and says plainly what is wrong)
    if (body?.attach?.id) {
      const r = await fetch(`${OC}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...doorHeaders() },
        body: JSON.stringify({
          harness: { kind: String(body.attach.kind || 'claude'), id: String(body.attach.id) },
          cwd: String(body.attach.cwd || ''),
          ...(body.attach.title ? { title: String(body.attach.title).slice(0, 80) } : {}),
          // a copy ("continue in a new session"): the original stays the terminal's
          ...(body.attach.fork ? { fork: true } : {}),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok)
        return NextResponse.json({ error: d.error || `brain ${r.status}` }, { status: r.status });
      bustCache();
      return NextResponse.json({ id: d.id, title: d.title });
    }
    const { name } = body;
    const title = String(name || '').slice(0, 80) || 'session';
    // slug `main` is reserved for THE MAIN session (/api/onboard creates it)
    if (slugify(title) === MAIN_SLUG) {
      return NextResponse.json({ error: 'the name "main" is reserved' }, { status: 409 });
    }
    // "fix this" (owner 11-29 10:01): the session is born WITH its brief, in this one request —
    // the same key sent again (its answer lost on a flapping channel) answers the same session
    if (body?.brief && typeof body.brief === 'object') {
      const key = typeof body.key === 'string' ? body.key : '';
      const text = typeof body.brief.text === 'string' ? body.brief.text : '';
      const refs = cleanRefs(body.brief.refs ?? []);
      if (!KEY_RE.test(key))
        return NextResponse.json({ error: 'a report needs its key' }, { status: 400 });
      if (!text.trim()) return NextResponse.json({ error: 'an empty report' }, { status: 400 });
      if (!refs)
        return NextResponse.json({ error: 'a file in this report is broken' }, { status: 400 });
      const agent =
        typeof body.agent === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.agent.trim())
          ? body.agent.trim()
          : undefined;
      try {
        const out = await createBriefed(oc, { title, agent, text, refs, key });
        console.log(
          `[fixit] ${out.again ? 'again' : out.adopted ? 'adopted' : 'created'} ${out.id} "${title}" key=${key.slice(0, 8)}`
        );
        bustCache();
        void sweepOrphans(oc);
        return NextResponse.json({ id: out.id, title: out.title, briefed: true });
      } catch (e) {
        const status = e instanceof FixError ? e.status : 502;
        return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status });
      }
    }
    // the roots sheet's ＋ on another computer: the brain makes it there, a proxy here
    const root = typeof body?.root === 'string' ? body.root.trim() : '';
    if (root && !ROOT_NAME.test(root)) {
      return NextResponse.json({ error: 'not a root name' }, { status: 400 });
    }
    // a role and an engine, when the client names them (without: the brain's default role, on
    // that role's default engine); the brain refuses an unknown one — its reason comes back
    const pick = (k: 'agent' | 'engine') =>
      typeof body?.[k] === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body[k].trim())
        ? { [k]: body[k].trim() }
        : {};
    const r = await fetch(`${OC}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...doorHeaders() },
      body: JSON.stringify({
        title,
        ...(root ? { root } : {}),
        ...pick('agent'),
        ...pick('engine'),
      }),
    });
    const s = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = s?.error || `brain ${r.status} on /session`;
      return NextResponse.json({ error: String(why) }, { status: r.status < 500 ? r.status : 502 });
    }
    bustCache();
    return NextResponse.json({ id: s.id, title: s.title });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

/** a request the phone's worker sent twice (tunnel, then TLS) runs once (lib/idem.ts) */
export const POST = idem(post);
