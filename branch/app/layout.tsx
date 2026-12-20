import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from 'next-themes';
import localFont from 'next/font/local';
import { DeviceAuth } from '@/components/device-auth';
import { DiagBoot } from '@/components/diag-boot';
import { FreshReload } from '@/components/fresh-reload';
import { PinStateLine } from '@/components/pin-state';
import { SkinProvider } from '@/components/skin/skin-provider';
import { ThemeColor } from '@/components/theme-color';
import { BOOT_CHUNK_GUARD } from '@/lib/chunk-recover';
import { DOOR_KEY } from '@/lib/tree-first';
import '@/styles/globals.css';

const commitMono = localFont({
  display: 'swap',
  variable: '--font-commit-mono',
  src: [
    { path: '../fonts/CommitMono-400-Regular.otf', weight: '400', style: 'normal' },
    { path: '../fonts/CommitMono-700-Regular.otf', weight: '700', style: 'normal' },
    { path: '../fonts/CommitMono-400-Italic.otf', weight: '400', style: 'italic' },
    { path: '../fonts/CommitMono-700-Italic.otf', weight: '700', style: 'italic' },
  ],
});

export const metadata: Metadata = {
  title: 'Bifrost',
  description: 'Voice & text sessions',
  manifest: '/manifest.json',
  appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Bifrost' },
};

export const viewport: Viewport = {
  themeColor: '#080810',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

// before first paint, every page: (1) the old sandbox build left a sticky
// `labmic` key on every device that tapped the tree — the phone sent a lab wav
// instead of its mic (10-14). Cleared here, read by nothing (lib/labmic.ts).
// (2) html[data-door] says whether this device walked the door yet, so the
// server-rendered tree paints at once on a first run and never flashes on a
// returning one (styles/brand.css § door).
const BOOT = `try{localStorage.removeItem('labmic');document.documentElement.dataset.door=localStorage.getItem('${DOOR_KEY}')?'done':'first';var d=document.documentElement.dataset.door;if(location.pathname==='/'&&d==='done')location.replace('/roots'+location.search+location.hash);else if((location.pathname==='/roots'||location.pathname==='/roots/')&&d==='first')location.replace('/'+location.search+location.hash)}catch(e){document.documentElement.dataset.door='done'}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={commitMono.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT }} />
        <script dangerouslySetInnerHTML={{ __html: BOOT_CHUNK_GUARD }} />
      </head>
      <body className="oz">
        <ThemeProvider
          attribute="data-theme"
          themes={[
            'aether',
            'terminus',
            'drift',
            'divergence',
            'transcendence',
            'control',
            'utopia',
            'stagnation',
          ]}
          defaultTheme="aether"
          // a world flip is one attribute, zero morph: transitions are
          // suppressed for the swap frame
          disableTransitionOnChange
        >
          <ThemeColor />
          <DiagBoot />
          {/* devices mode: a 401 reauth hint → one refresh + retry, or /pair (tailnet: inert) */}
          <DeviceAuth />
          {/* after pairing through a trunk: the app's traffic on the QR-pinned channel (lib/pinned.ts) */}
          <PinStateLine />
          <FreshReload />
          {/* skins: the skin this root wears (theme, words, voice, stages) — nothing when none is chosen */}
          <SkinProvider>{children}</SkinProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
