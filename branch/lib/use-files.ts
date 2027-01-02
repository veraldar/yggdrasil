'use client';

/** The files that go with a comment: picked or pasted, each goes to the brain at once in pieces
 *  (lib/file-upload), and its REF rides the message, as in a session's footer. The ones the brain has
 *  stay with the words over a reload (lib/draft-files). */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Attach } from '@/components/app/attach';
import { readied } from '@/lib/downscale';
import { loadDraftFiles, saveDraftFiles } from '@/lib/draft-files';
import { FILES_PER_MESSAGE, type FileRef, fileUrl, isImageMime } from '@/lib/file-ref';
import { uploadFile } from '@/lib/file-upload';

export type Files = ReturnType<typeof useFiles>;

/** `draft` names where they are kept ('' = not known yet: nothing can be picked) */
export function useFiles(draft: string, onError: (why: string) => void) {
  const list = useRef<Attach[]>([]);
  const [files, setFiles] = useState<Attach[]>([]);
  const last = useRef(0);
  /** picked and still being made small: they take a place already */
  const coming = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const here = useRef(draft);
  const tell = useRef(onError);
  useEffect(() => {
    tell.current = onError;
  });

  const put = useCallback((next: Attach[]) => {
    list.current = next;
    setFiles(next);
    try {
      saveDraftFiles(localStorage, here.current, next);
    } catch {
      /* no storage: they last as long as this page */
    }
  }, []);

  const clear = useCallback((gone: Attach[]) => {
    for (const a of gone) {
      a.stop?.abort();
      if (a.preview) URL.revokeObjectURL(a.preview);
    }
  }, []);

  useEffect(() => {
    here.current = draft;
    let kept: FileRef[] = [];
    try {
      kept = loadDraftFiles(localStorage, draft);
    } catch {
      /* no storage */
    }
    list.current = kept.map((ref) => ({
      key: ++last.current,
      name: ref.name,
      mime: ref.mime,
      ref,
      ...(isImageMime(ref.mime) && { preview: fileUrl(ref) }),
    }));
    setFiles(list.current);
    return () => {
      here.current = '';
      clear(list.current);
      list.current = [];
    };
  }, [draft, clear]);

  const upload = useCallback(
    (key: number) => {
      const a = list.current.find((x) => x.key === key);
      if (!a?.blob || a.ref) return;
      const mark = (patch: Partial<Attach>) =>
        put(list.current.map((x) => (x.key === key ? { ...x, ...patch } : x)));
      const stop = new AbortController();
      mark({ failed: false, have: 0, stop });
      void uploadFile(a.blob, a.name, a.mime, {
        signal: stop.signal,
        onProgress: (have) => {
          if (!stop.signal.aborted) mark({ have });
        },
      }).then((r) => {
        if (stop.signal.aborted || !list.current.some((x) => x.key === key)) return; // removed meanwhile
        if ('ref' in r) return mark({ ref: r.ref, blob: undefined, failed: false });
        tell.current(`${a.name}: ${r.error}`);
        // refused in the brain's own words: a second try cannot help. Anything else is one tap from a retry
        if (r.refused) {
          clear(list.current.filter((x) => x.key === key));
          put(list.current.filter((x) => x.key !== key));
        } else mark({ failed: true });
      });
    },
    [put, clear]
  );

  const add = useCallback(
    (picked: File[]) => {
      const at = here.current;
      if (!at || !picked.length) return;
      const room = Math.max(0, FILES_PER_MESSAGE - list.current.length - coming.current);
      if (picked.length > room) tell.current(`at most ${FILES_PER_MESSAGE} files in one message`);
      const take = picked.slice(0, room);
      coming.current += take.length;
      // one after the other: the chips stand in the order they were picked in
      chain.current = chain.current.then(async () => {
        for (const f of take) {
          const { blob, name, mime } = await readied(f);
          coming.current--;
          if (here.current !== at) continue; // left while it was made small
          const key = ++last.current;
          const preview = isImageMime(mime) ? URL.createObjectURL(blob) : undefined;
          put([...list.current, { key, name, mime, preview, blob }]);
          upload(key);
        }
      });
    },
    [put, upload]
  );

  const drop = useCallback(
    (key: number) => {
      clear(list.current.filter((a) => a.key === key));
      put(list.current.filter((a) => a.key !== key));
    },
    [put, clear]
  );

  /** these went: what was picked while they did stays */
  const sent = useCallback(
    (refs: FileRef[]) => {
      const went = list.current.filter((a) => a.ref && refs.includes(a.ref));
      clear(went);
      put(list.current.filter((a) => !went.includes(a)));
    },
    [put, clear]
  );

  return {
    files,
    /** a message waits until the brain has every one */
    ready: files.every((a) => a.ref),
    refs: files.flatMap((a) => (a.ref ? [a.ref] : [])),
    open: !!draft,
    add,
    retry: upload,
    drop,
    sent,
  };
}
