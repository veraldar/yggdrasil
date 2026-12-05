import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  eslint: { ignoreDuringBuilds: true },
  // scripts/release.sh builds with NEXT_OUTPUT=standalone: the release ships .next/standalone (only the
  // node_modules the server needs) instead of the whole dev tree. Everyday builds are unchanged.
  // the vetted library shelf (public/shelf): a sealed live artifact has no origin, so it loads these
  // as an anonymous CORS fetch — they must say yes to any origin, never sniff, and cache for good
  // (the version is in the file name; the page pins the bytes by integrity anyway)
  async headers() {
    return [
      {
        source: '/shelf/:file*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
  ...(process.env.NEXT_OUTPUT === 'standalone' ? { output: 'standalone' as const } : {}),
};

export default nextConfig;
