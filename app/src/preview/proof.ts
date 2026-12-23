// Development only: proof of a lane's change (engine `proofV1`) over `?preview=review`, answering `thread_proof`,
// `thread_proof_picture` and `project_proof` as the engine would:
//   (no &proof)          none was taken, and the project's checks ran
//   &proof=pictures      a before and after pair and a phone picture of this version, checks passed
//   &proof=stale         the code changed after the pictures and the checks
//   &proof=none          none taken, and no checks ran
//   &proof=failed        pictures of this version, and a check that failed
//   &proof=unknown       the version can't be told
//   &proof=unsupported   a lane without a browser or a dev command
//   &proof=older         an engine without proofV1: no section
// Every picture is drawn here, on a canvas; nothing is a real screen.

const id = (n: number) => `9a0b1c2d-0000-4000-8000-${String(n).padStart(12, "0")}`;
let automatic = true;

type Shot = { n: number; shows: string; size: "phone" | "desktop"; width: number; height: number; minutes: number; before?: boolean; pair?: number };
const SHOTS: Shot[] = [
  { n: 1, shows: "The refund dialog before the change: only a full refund", size: "desktop", width: 1024, height: 656, minutes: 14, before: true },
  { n: 2, shows: "Refunding two line items, with VAT and the balance that remains", size: "desktop", width: 1024, height: 656, minutes: 6, pair: 1 },
  { n: 3, shows: "The same dialog at phone width", size: "phone", width: 390, height: 780, minutes: 5 },
];

export function previewProof(command: string, args: Record<string, unknown>, word: string | null): unknown {
  switch (command) {
    case "thread_proof": {
      const pictures = word && ["pictures", "stale", "failed", "unknown"].includes(word) ? SHOTS : [];
      const state = word === "stale" ? "earlier" : word === "unknown" ? "unknown" : "current";
      return {
        thread: args.thread, supported: word !== "unsupported", automatic, running: false,
        pictures: pictures.map(({ n, minutes, pair, before, ...shot }) => ({
          id: id(n), ...shot, page: "/orders/1042", at: Date.now() - minutes * 60_000, bytes: 48_000, state: before ? "earlier" : state,
          before: !!before, ...(pair ? { pair: id(pair) } : {}),
        })),
        checks: word === "none" ? [] : [
          { name: "npm run typecheck", role: "typecheck", state: "passed" },
          { name: "npm test", role: "test", state: word === "failed" ? "failed" : "passed" },
          { name: "npm run lint", role: "lint", state: "notRun" },
        ],
        checksState: word === "none" ? "unknown" : state,
      };
    }
    case "thread_proof_picture": {
      const shot = SHOTS.find(({ n }) => id(n) === args.picture);
      if (!shot) throw { reason: "proofNotFound", message: "That picture isn’t kept any more." };
      return { thread: args.thread, picture: args.picture, type: "image/jpeg", data: draw(shot) };
    }
    case "project_proof":
      automatic = args.automatic === true;
      return {};
    default:
      return undefined;
  }
}

/** A made-up refund dialog, as the lane's app might show it. */
function draw({ width, height, size, before }: Shot): string {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [width, height];
  const context = canvas.getContext("2d")!;
  const box = (color: string, x: number, y: number, w: number, h: number, radius = 8) => {
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(x, y, w, h, radius);
    context.fill();
  };
  const text = (words: string, x: number, y: number, font: string, color: string) => {
    context.font = `${font} system-ui, sans-serif`;
    context.fillStyle = color;
    context.fillText(words, x, y);
  };
  const phone = size === "phone";
  const [left, inner] = phone ? [20, width - 40] : [262, 500];
  box("rgb(238 240 243)", 0, 0, width, height, 0);
  box("rgb(255 255 255)", 0, 0, width, 52, 0);
  text("Acme orders", 20, 32, "600 16px", "rgb(30 34 40)");
  box("rgb(255 255 255)", left, 96, inner, before ? 240 : 420, 12);
  text("Refund order 1042", left + 24, 138, "600 20px", "rgb(30 34 40)");
  const rows = before ? [["Full refund", "€148.00"]] : [["Canvas bag", "€42.00"], ["Enamel mug", "€18.00"], ["VAT, 20%", "€12.00"], ["Remaining balance", "€76.00"]];
  rows.forEach(([name, amount], index) => {
    const y = 182 + index * 46;
    if (!before && index < 2) box("rgb(38 110 90)", left + 24, y - 13, 16, 16, 4);
    text(name!, left + (before || index > 1 ? 24 : 52), y, "15px", "rgb(60 66 76)");
    text(amount!, left + inner - 100, y, "15px", "rgb(30 34 40)");
  });
  box("rgb(38 110 90)", left + 24, before ? 256 : 436, inner - 48, 44, 8);
  text(before ? "Refund €148.00" : "Refund €72.00", left + inner / 2 - 56, before ? 284 : 464, "600 15px", "rgb(255 255 255)");
  return canvas.toDataURL("image/jpeg", 0.85).split(",")[1]!;
}
