'use client';

/** /settings — home's own settings. Rev 3.0 (owner 12-24): the SkinPicker is the FIRST block (skin and theme, the themes as cards in the
 *  shape of today's world cards; the same block opens a root's own settings page), then, in today's order, about and the rows:
 *  harnesses › and roles › (Settings v2: both live under the home root, /roots/<home>/harnesses and /roots/<home>/roles — the same
 *  two rows sit on every root's own settings page), walk-through, voice tests (+ "account & devices ›" behind a v1 trunk).
 *  Picking a theme applies at once via next-themes — one data-theme attribute on <html>, transitions suppressed for the swap frame. */
import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RootsKey } from '@/components/app/header-parts';
import { HOME_ROOT_KEY, type Tree } from '@/components/roots-sheet';
import { SkinPicker } from '@/components/skin/skin-picker';
import { useTrunkMode } from '@/lib/auth-mode';
import { VERSION } from '@/lib/version';
import { VOICE_TEST_SLUG, ensureVoiceTestRoom, setVoiceTest, voiceTestOn } from '@/lib/voice-test';
import { chosenWorld } from '@/lib/worlds';

export default function SettingsPage() {
  const router = useRouter();
  // v1 (trunk mode): the account, its 2FA and the devices live on the trunk — one link there
  const trunk = useTrunkMode();
  const { setTheme } = useTheme();
  // voice tests in their own room (lib/voice-test.ts) — device-local
  const [vt, setVt] = useState(false);
  const [vtBusy, setVtBusy] = useState(false);
  const [vtErr, setVtErr] = useState('');
  // the walk-through again (UX-CALM): MAIN's first-turn card, in the test room
  const [walkBusy, setWalkBusy] = useState(false);
  const [walkErr, setWalkErr] = useState('');

  async function walkAgain() {
    setWalkBusy(true);
    setWalkErr('');
    try {
      await ensureVoiceTestRoom();
      router.push(`/session/${VOICE_TEST_SLUG}?teach=1`);
    } catch (e) {
      setWalkErr(e instanceof Error ? e.message : String(e));
      setWalkBusy(false);
    }
  }

  // the home root's name — picking a world here also persists it on the home root
  const [homeRoot, setHomeRoot] = useState('');
  useEffect(() => {
    setVt(voiceTestOn());
    try {
      setHomeRoot(localStorage.getItem(HOME_ROOT_KEY) || '');
    } catch {
      /* private mode */
    }
    fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Tree>) : null))
      .then((t) => {
        if (!t?.home?.name) return;
        setHomeRoot(t.home.name);
        // the home root's world only once one was picked (theme_rev > 0): its unpicked default
        // must not overwrite the world this phone shows (11-23: it flipped the app dark)
        const w = chosenWorld(t.home.theme, t.home.theme_rev);
        if (w) setTheme(w);
      })
      .catch(() => {});
  }, [setTheme]);

  async function toggleVoiceTest() {
    const on = !vt;
    setVtBusy(true);
    setVtErr('');
    try {
      await setVoiceTest(on);
      setVt(on);
    } catch (e) {
      setVtErr(e instanceof Error ? e.message : String(e));
    } finally {
      setVtBusy(false);
    }
  }

  // the home root's own pages: /roots/<home name>/… (the name is known once the tree is read)
  const homeBase = homeRoot ? `/roots/${encodeURIComponent(homeRoot)}` : '';

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      {/* roots key + title: no back key (back is the phone's) and no ⋮ */}
      <header className="oz-head oz-head2" data-testid="settings-head">
        <div className="oz-hl">
          <RootsKey />
        </div>
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="settings-title">
          settings
        </h1>
      </header>

      {/* skin and theme, home's: the first block (the themes are cards; picking one wears it on the home root at once) */}
      {homeRoot && (
        <SkinPicker
          rootId={homeRoot}
          rootName={homeRoot}
          isHome
          reachable
          onWorld={(w) => setTheme(w)}
        />
      )}

      <section className="oz-blk">
        <h2>about</h2>
        <ul className="oz-kv">
          <li>
            <span>bifrost</span>
            <span>{VERSION} · a Veraldar product.</span>
            <span />
          </li>
          <li>
            <span>license</span>
            <span>AGPL-3.0</span>
            <span />
          </li>
        </ul>
      </section>

      {/* the simple menu (owner feedback): rows, nothing else — harnesses and roles open their
          pages under the home root; walk-through re-walks in the test room; voice tests toggle
          their own room */}
      <section className="oz-blk">
        {trunk && (
          <li className="prow">
            {/* the trunk's own page (same origin, not this app's): a full navigation */}
            <a href="/account" data-testid="account-link" className="oz-k bar">
              <span className="truncate">account &amp; devices ›</span>
            </a>
          </li>
        )}
        <ul className="plist">
          <li className="prow">
            {homeBase ? (
              <Link
                href={`${homeBase}/harnesses`}
                data-testid="harnesses-link"
                className="oz-k bar"
              >
                <span className="truncate">harnesses ›</span>
              </Link>
            ) : (
              <span
                className="oz-k bar opacity-50"
                aria-disabled="true"
                data-testid="harnesses-link"
              >
                <span className="truncate">harnesses ›</span>
              </span>
            )}
          </li>
          <li className="prow">
            {homeBase ? (
              <Link href={`${homeBase}/roles`} data-testid="agents-link" className="oz-k bar">
                <span className="truncate">roles ›</span>
              </Link>
            ) : (
              <span className="oz-k bar opacity-50" aria-disabled="true" data-testid="agents-link">
                <span className="truncate">roles ›</span>
              </span>
            )}
          </li>
          <li className="prow">
            <button
              type="button"
              data-testid="walk-again"
              disabled={walkBusy}
              onClick={() => void walkAgain()}
              className="oz-k bar"
            >
              <span className="truncate">walk-through · walk it</span>
            </button>
          </li>
          <li className="prow">
            <button
              type="button"
              role="switch"
              aria-checked={vt}
              aria-label="voice tests in their own room"
              data-testid="voice-test-toggle"
              disabled={vtBusy}
              onClick={() => void toggleVoiceTest()}
              className={`oz-k bar ${vt ? 'on' : ''}`}
            >
              <span className="truncate">voice tests · {vt ? 'on' : 'off'}</span>
            </button>
          </li>
          {vt && (
            // the way into the test room, as it was beside the switch: its own bare button
            <li className="prow">
              <Link
                href={`/session/${VOICE_TEST_SLUG}`}
                data-testid="voice-test-state"
                className="oz-k bar"
              >
                <span className="truncate">{VOICE_TEST_SLUG}</span>
              </Link>
            </li>
          )}
        </ul>
        {walkErr && <p className="note text-[var(--oz-danger)]">{walkErr}</p>}
        {vtErr && <p className="note text-[var(--oz-danger)]">{vtErr}</p>}
      </section>
    </main>
  );
}
