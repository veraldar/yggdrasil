/**
 * The face's QR lifecycle (the trunk's /t/pair/qr/:id): GET draws the live QR (a mint is cached
 * in process memory — the codes live in ap's registry anyway), DELETE burns it, POST …/regenerate
 * mints a fresh one. Device/admin law. Shapes: { qr_svg, expires_in, url }.
 */
import { NextResponse } from 'next/server';
import { adminConsoleOrDevice, consoleQrMint } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Cached = { id: string; svg: string; url: string; exp: number };
const g = globalThis as { __apQr?: Cached | null };

async function live(): Promise<Cached> {
  if (g.__apQr && g.__apQr.exp > Date.now()) return g.__apQr;
  const mint = await consoleQrMint();
  const rec: Cached = { id: Math.random().toString(16).slice(2, 10), svg: mint.qr_svg, url: mint.url, exp: Date.now() + mint.expires_in * 1000 };
  g.__apQr = rec;
  return rec;
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminConsoleOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  const qr = await live();
  return NextResponse.json({ qr_svg: qr.svg, url: qr.url, expires_in: Math.max(1, Math.round((qr.exp - Date.now()) / 1000)) }, { headers: NO_STORE });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminConsoleOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  g.__apQr = null;
  const qr = await live();
  return NextResponse.json({ qr_svg: qr.svg, url: qr.url, expires_in: Math.max(1, Math.round((qr.exp - Date.now()) / 1000)) }, { headers: NO_STORE });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminConsoleOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  g.__apQr = null;
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
