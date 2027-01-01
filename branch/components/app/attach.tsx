'use client';

/** The paper-clip key and the chips of picked files: one look and one behaviour in a session's footer
 *  (app/session/[slug]/page.tsx) and in the comment foot (components/app/comment-foot.tsx). */
import { useRef } from 'react';
import { LineIcon } from '@/components/line-icon';
import { type FileRef, fmtProgress, fmtSize, uploadPercent } from '@/lib/file-ref';

/** a picked file: uploading until the brain gives its REF */
export type Attach = {
  key: number;
  name: string;
  mime: string;
  preview?: string; // an image's thumbnail (object URL)
  ref?: FileRef;
  /** the bytes, kept until the brain has them: a failed upload is one tap from a retry */
  blob?: Blob;
  /** the upload gave up: the chip stays, a tap sends it again (owner 11-29: never vanish) */
  failed?: boolean;
  /** bytes the brain has so far, while it uploads */
  have?: number;
  /** ends the upload: the chip was removed */
  stop?: AbortController;
};

/** every file a paste or a drop carries: some browsers put it only in `items` */
export function filesOf(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  const out = Array.from(dt.files || []);
  for (const it of Array.from(dt.items || [])) {
    if (it.kind !== 'file') continue;
    const f = it.getAsFile();
    if (f && !out.some((x) => x.name === f.name && x.size === f.size && x.type === f.type)) {
      out.push(f);
    }
  }
  return out;
}

/** single paper-clip key — opens the phone's picker: any file, a photo, the camera (package 2: files
 *  are files) */
export function AttachKey({
  onFiles,
  ghost,
  disabled,
}: {
  onFiles: (files: File[]) => void;
  /** true = this tap was not meant for the key */
  ghost?: () => boolean;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label="attach"
        disabled={disabled}
        onClick={() => {
          if (!ghost?.()) input.current?.click();
        }}
        className="oz-k"
      >
        <LineIcon name="attach" size={16} />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files || []));
          e.currentTarget.value = '';
        }}
      />
    </>
  );
}

export function AttachChips({
  files,
  onRetry,
  onDrop,
}: {
  files: Attach[];
  onRetry: (key: number) => void;
  onDrop: (key: number) => void;
}) {
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap gap-1 pb-1">
      {files.map((a) => (
        <span
          key={a.key}
          data-testid="attachment"
          data-state={a.ref ? 'ready' : a.failed ? 'failed' : 'sending'}
          className="oz-box relative flex items-center gap-1.5 overflow-hidden px-2 py-1 text-xs"
          style={a.failed ? { borderColor: 'var(--oz-danger)' } : undefined}
        >
          {a.preview && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.preview} alt="" className="h-6 w-6 object-cover" />
          )}
          <span className="max-w-28 truncate text-[var(--oz-dim)]">{a.name}</span>
          {a.ref ? (
            <span
              data-testid="upload-done"
              className="flex items-center gap-1 whitespace-nowrap text-[var(--oz-success)]"
            >
              <LineIcon name="check" size={10} /> {fmtSize(a.ref.size)}
            </span>
          ) : (
            !a.failed &&
            a.blob && (
              <span
                role="progressbar"
                aria-label={`uploading ${a.name}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={uploadPercent(a.have || 0, a.blob.size)}
                className="whitespace-nowrap tabular-nums"
              >
                {fmtProgress(a.have || 0, a.blob.size)}
                <i
                  className="oz-breathe absolute bottom-0 left-0 h-0.5 bg-[var(--oz-active)] transition-[width] duration-300"
                  style={{ width: `${uploadPercent(a.have || 0, a.blob.size)}%` }}
                />
              </span>
            )
          )}
          {a.failed && (
            <button
              type="button"
              aria-label={`retry ${a.name}`}
              onClick={() => onRetry(a.key)}
              className="text-[var(--oz-danger)] hover:text-[var(--oz-text)]"
            >
              <LineIcon name="refresh" size={10} />
            </button>
          )}
          <button
            type="button"
            aria-label={`remove ${a.name}`}
            onClick={() => onDrop(a.key)}
            className="text-[var(--oz-dim)] hover:text-[var(--oz-text)]"
          >
            <LineIcon name="close" size={10} />
          </button>
        </span>
      ))}
    </div>
  );
}
