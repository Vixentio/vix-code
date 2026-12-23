import { useEffect, useState } from "react";

import { threads as engineThreads, type Failure } from "../ipc.ts";
import { isVideo, shownSides, videoLength, type FileSides, type ShownSide } from "../model/pictures.ts";

// A picture, PDF or video of a lane's change, before and now, where the text diff has nothing to show. The files are
// drawn only as images and videos from `data:` addresses, so nothing inside one runs, and the content security policy
// (`media-src data:`) refuses anything a video names elsewhere.

export function PictureDiff({ thread, path, revision }: { thread: string; path: string; /** Read again when it changes. */ revision: string }) {
  const [read, setRead] = useState<{ key: string; sides?: FileSides; error?: string } | null>(null);
  const key = `${thread}:${path}`;
  useEffect(() => {
    let current = true;
    engineThreads.fileSides(thread, path)
      .then((sides) => current && setRead({ key, sides }))
      .catch((error: Failure) => current && setRead({ key, error: error.message }));
    return () => { current = false; };
  }, [thread, path, key, revision]);
  // The last answer stays while the same file is read again.
  if (read?.key !== key) return <p className="px-4 py-2 font-sans text-fg-secondary">Reading both versions…</p>;
  if (!read.sides) return <p className="px-4 py-2 font-sans text-fg-secondary">{read.error}</p>;
  const kind = read.sides.type === "application/pdf" ? "pdf" : isVideo(read.sides.type) ? "video" : "picture";
  return (
    <div className="@container p-3 font-sans">
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
        {shownSides(read.sides).map((side) => <Side key={`${side.title}:${side.source?.length}`} side={side} path={path} kind={kind} />)}
      </div>
    </div>
  );
}

const FAILED_WORDS = {
  pdf: "This computer’s window can’t draw a PDF. Open the file to see it.",
  picture: "This picture can’t be drawn.",
  video: "This video can’t be played here. Open the file to see it.",
};

function Side({ side, path, kind }: { side: ShownSide; path: string; kind: keyof typeof FAILED_WORDS }) {
  const pdf = kind === "pdf";
  const [measure, setMeasure] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const words = failed ? FAILED_WORDS[kind] : side.words;
  const facts = [pdf && side.source && !failed ? "first page" : null, measure, side.size].filter(Boolean).join(" · ");
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="flex min-w-0 items-baseline gap-2 text-xs">
        <span className="min-w-0 truncate font-medium text-fg-secondary">{side.title}</span>
        {facts && <span className="ml-auto shrink-0 text-fg-tertiary tabular-nums">{facts}</span>}
      </figcaption>
      <div className="flex min-h-32 flex-1 items-center justify-center rounded-control border border-hairline p-3">
        {side.source && !failed && kind === "video"
          ? <video src={side.source} controls preload="auto" aria-label={`${path}, ${side.title.toLowerCase()}`} className="max-h-[60vh] max-w-full"
              onError={() => setFailed(true)}
              onLoadedMetadata={({ currentTarget: video }) => setMeasure(videoLength(video.duration))} />
          : side.source && !failed
          ? <img src={side.source} alt={`${path}, ${side.title.toLowerCase()}`} className={`max-h-[60vh] max-w-full object-contain ${pdf ? "bg-white" : ""}`}
              onError={() => setFailed(true)}
              onLoad={({ currentTarget: image }) => { if (!pdf) setMeasure(`${image.naturalWidth} × ${image.naturalHeight}`); }} />
          : <p className="text-center text-xs text-fg-secondary">{words}</p>}
      </div>
    </figure>
  );
}
