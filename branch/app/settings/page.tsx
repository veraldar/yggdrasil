'use client';

/** /settings — home's own settings, ONE page for the root (rev 3.1, owner 12-24 14:02), in this order: about · skin (the SkinPicker: one row
 *  per installed skin, its own themes as cards) · voice · account & devices › (behind a v1 trunk) · harnesses › · roles › (Settings v2: both live
 *  under the home root, /roots/<home>/harnesses and /roots/<home>/roles) · walk-through · voice tests · MAIN (MAIN's own session settings,
 *  the same component as /session/main/settings, which now lands here at #main). The header is the title only: no key of any kind (the
 *  phone's back is the way out). Picking a world applies at once via next-themes — one data-theme attribute on <html>. */
import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MainBlock } from '@/components/app/main-block';
import { AppsBlock } from '@/components/apps/apps-block';
import { HomeTrustBlock } from '@/components/home-trust';
import { IncognitoMark } from '@/components/perms/incognito';
import { PermsRow } from '@/components/perms/perms-row';
import { HOME_ROOT_KEY, type Tree } from '@/components/roots-sheet';
import { SkinPicker } from '@/components/skin/skin-picker';
import { VoiceBlock } from '@/components/voice-block';
import { useTrunkMode } from '@/lib/auth-mode';
import { useLibrary } from '@/lib/mods-client';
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

  // apps: the library's row and home's apps block show once there is an app
  const { lib } = useLibrary();

  // the home root's own pages: /roots/<home name>/… (the name is known once the tree is read)
  const homeBase = homeRoot ? `/roots/${encodeURIComponent(homeRoot)}` : '';

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6">
      {/* the title only: no roots key, no back key, no ⋮ (back is the phone's) */}
      <header className="oz-head oz-head2" data-testid="settings-head">
        <h1 className="oz-slug min-w-0 flex-1 truncate text-[13px]" data-testid="settings-title">
          {homeRoot && <IncognitoMark root={homeRoot} label={homeRoot} />}
          settings
        </h1>
      </header>

      <section className="oz-blk" data-testid="settings-about">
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

      {/* skin, home's (heading `skin`): one row per installed skin, its own themes as cards; a tap wears that skin in that theme on the home root */}
      {homeRoot && (
        <SkinPicker
          rootId={homeRoot}
          rootName={homeRoot}
          isHome
          reachable
          onWorld={(w) => setTheme(w)}
        />
      )}

      {/* the voice home speaks in, and every root that picked none */}
      {homeRoot && <VoiceBlock rootId={homeRoot} rootName={homeRoot} isHome reachable />}

      {/* the simple menu (owner feedback): rows, nothing else — harnesses and roles open their
          pages under the home root; walk-through re-walks in the test room; voice tests toggle
          their own room */}
      {trunk && <HomeTrustBlock />}

      <section className="oz-blk" data-testid="settings-rows">
        <ul className="plist">
          {trunk && (
            <li className="prow">
              {/* the trunk's own page (same origin, not this app's): a full navigation */}
              <a href="/account" data-testid="account-link" className="oz-k bar">
                <span className="truncate">account &amp; devices ›</span>
              </a>
            </li>
          )}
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
          {homeBase && (
            <li className="prow">
              <Link href={`${homeBase}/models`} data-testid="models-link" className="oz-k bar">
                <span className="truncate">models ›</span>
              </Link>
            </li>
          )}
          <li className="prow">
            <PermsRow root={homeRoot} slug={encodeURIComponent(homeRoot)} />
          </li>
          {!!lib?.mods.length && (
            <li className="prow">
              <Link href="/settings/apps" data-testid="library-link" className="oz-k bar">
                <span className="truncate">app library ›</span>
              </Link>
            </li>
          )}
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

      {homeRoot && (
        <AppsBlock root={homeRoot} label={homeRoot} slug={encodeURIComponent(homeRoot)} reachable />
      )}

      {/* MAIN's own session settings, last (rev 3.1 P5): the home root's MAIN is the session `main` */}
      <MainBlock slug="main" />
    </main>
  );
}
