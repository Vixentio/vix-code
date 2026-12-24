import { Loading, Skeleton } from "@vixentio/ui/affect/skeleton-clean";

// What a whole page or list shows while it's read: grey shapes where its parts will be, with the words for screen
// readers. A wait inside a page (a section, a button) keeps its words.

const LINES = ["w-11/12", "w-full", "w-4/5", "w-2/3"];
const Lines = ({ count = 3 }: { count?: number }) => <div className="flex flex-col gap-2.5">{LINES.slice(0, count).map((width) => <Skeleton key={width} className={`h-3 ${width}`} />)}</div>;

/** A pull or merge request (PullParts' PullShell): its change on the left, its people and talk beside it. */
export function PullLoading({ label }: { label: string }) {
  return (
    <Loading label={label} className="@container flex min-h-0 flex-1 flex-col">
      <div className="border-b border-hairline px-6 pb-5">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="mt-3.5 h-3 w-72" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-hidden"><div className="mx-auto flex max-w-[800px] flex-col gap-9 px-6 pt-6">
          <Lines count={4} />
          <Skeleton className="h-24 w-full" />
          <Lines />
        </div></div>
        <div className="hidden w-[380px] shrink-0 flex-col gap-8 border-l border-hairline px-6 pt-6 @min-[940px]:flex @min-[1240px]:w-[440px]">
          <Lines count={2} />
          <Lines />
        </div>
      </div>
    </Loading>
  );
}

/** Messages, the person's on the right and an agent's on the left, in the caller's own column. */
export function TalkLoading({ label, className }: { label: string; className?: string }) {
  return (
    <Loading label={label} className={`flex flex-col gap-6 ${className ?? ""}`}>
      <Skeleton className="h-10 w-2/5 self-end" />
      <Lines count={4} />
      <Skeleton className="h-10 w-1/3 self-end" />
      <Lines />
    </Loading>
  );
}

/** A table's rows: a number, a title with its line, a state. */
export function RowsLoading({ label }: { label: string }) {
  return (
    <Loading label={label}>
      {["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-2/5", "w-1/2"].map((width, index) => (
        <div key={index} className="flex h-12 items-center gap-8 border-b border-hairline px-6">
          <Skeleton className="h-3 w-12" />
          <div className="flex min-w-0 flex-1 flex-col gap-2"><Skeleton className={`h-3 ${width}`} /><Skeleton className="h-2 w-1/4" /></div>
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </Loading>
  );
}
