import assert from "node:assert/strict";
import { test } from "node:test";

import type { Attachment } from "../src/model/attachments.ts";
import { guidance, type CloudSteering } from "../src/model/cloudWatch.ts";
import { cloudWords } from "../src/model/cloudWords.ts";
import {
  GUIDANCE_PICTURES, looksLike, nextEncoding, PICTURE_BYTES, PICTURE_WORDS, pictureRefusal, pictureSelection, pictureWords,
  uploadGuidancePictures, type PicturePorts, type PictureType,
} from "../src/model/guidancePictures.ts";

const WORK = "33333333-3333-4333-8333-333333333333";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5]);
const picture = (n: number, kind: Attachment["kind"] = "image"): Attachment =>
  ({ id: `shot-${n}.png`, name: `Screenshot ${n}.png`, size: 10, kind, draft: "d1" });
const ids = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

function ports(encoded: (n: number) => { type: PictureType; bytes: Uint8Array } = () => ({ type: "image/png", bytes: PNG })) {
  let made = 0;
  const uploads: { work: string; attachment: string; type: string; size: number }[] = [];
  let reads = 0;
  const value: PicturePorts & { uploads: typeof uploads; reads: () => number; answer?: (id: string) => { id: string } } = {
    uploads,
    reads: () => reads,
    async read() { reads += 1; return new ArrayBuffer(4); },
    async encode() { return encoded(reads); },
    async upload(work, attachment, type, bytes) {
      uploads.push({ work, attachment, type, size: bytes.length });
      return value.answer ? value.answer(attachment) : { id: attachment };
    },
    newID: () => ids((made += 1)),
  };
  return value;
}

test("guidance takes pictures only, up to four, and says plainly why not", () => {
  assert.equal(pictureRefusal([picture(1), picture(2)]), null);
  assert.equal(pictureRefusal([picture(1), picture(2, "file")]), PICTURE_WORDS.only);
  assert.equal(pictureRefusal(Array.from({ length: GUIDANCE_PICTURES + 1 }, (_, i) => picture(i))), PICTURE_WORDS.many);
});

test("pictures are saved as PNG first, then JPEG, then smaller JPEG, and give up after a few tries", () => {
  const first = nextEncoding(null)!;
  assert.deepEqual(first, { type: "image/png", quality: 1, scale: 1 });
  const second = nextEncoding(first, PICTURE_BYTES * 2, 1)!;
  assert.equal(second.type, "image/jpeg");
  assert.equal(second.scale, 1);
  const third = nextEncoding(second, PICTURE_BYTES * 4, 2)!;
  assert.ok(third.scale < 0.5 && third.scale >= 0.1);
  assert.equal(nextEncoding(third, PICTURE_BYTES * 2, 5), null);
});

test("the bytes must start the way their type says", () => {
  assert.equal(looksLike("image/png", PNG), true);
  assert.equal(looksLike("image/jpeg", JPEG), true);
  assert.equal(looksLike("image/png", JPEG), false);
  assert.equal(looksLike("image/jpeg", PNG), false);
});

test("pictures upload in order and a resend uploads none twice", async () => {
  const fake = ports();
  const uploaded = new Map<string, string>();
  const first = await uploadGuidancePictures(WORK, [picture(1), picture(2)], fake, uploaded);
  assert.deepEqual(first, [ids(1), ids(2)]);
  assert.deepEqual(fake.uploads.map((u) => [u.work, u.attachment, u.type]), [[WORK, ids(1), "image/png"], [WORK, ids(2), "image/png"]]);
  const again = await uploadGuidancePictures(WORK, [picture(1), picture(2)], fake, uploaded);
  assert.deepEqual(again, first);
  assert.equal(fake.uploads.length, 2);
});

test("a picture too large, of the wrong type or answered with another id is refused before the guidance goes", async () => {
  const big = new Uint8Array(PICTURE_BYTES + 1);
  big.set(JPEG);
  const large = ports(() => ({ type: "image/jpeg", bytes: big }));
  await assert.rejects(uploadGuidancePictures(WORK, [picture(1)], large, new Map()), (e: { message?: string }) => e.message === PICTURE_WORDS.large);
  assert.equal(large.uploads.length, 0);
  const mislabelled = ports(() => ({ type: "image/png", bytes: JPEG }));
  await assert.rejects(uploadGuidancePictures(WORK, [picture(1)], mislabelled, new Map()), (e: { message?: string }) => e.message === PICTURE_WORDS.unreadable);
  const other = ports();
  other.answer = () => ({ id: ids(99) });
  await assert.rejects(uploadGuidancePictures(WORK, [picture(1)], other, new Map()), { reason: "invalid_answer" });
  await assert.rejects(uploadGuidancePictures(WORK, [picture(1, "file")], ports(), new Map()), (e: { message?: string }) => e.message === PICTURE_WORDS.only);
});

test("the selection names one picture alone, several with the first again", () => {
  assert.equal(pictureSelection([]), null);
  assert.deepEqual(pictureSelection([ids(1)]), { picture: ids(1) });
  assert.deepEqual(pictureSelection([ids(1), ids(2)]), { picture: ids(1), pictures: [ids(1), ids(2)] });
});

test("refusals read as plain words, never a server's message", () => {
  assert.equal(cloudWords({ reason: "too_many_attachments", message: "server says" }), PICTURE_WORDS.tooMany);
  assert.equal(pictureWords({ reason: "invalid_attachment", message: "<b>from a server</b>" }), PICTURE_WORDS.large);
  assert.equal(pictureWords({ reason: "invalid_attachment", message: PICTURE_WORDS.only }), PICTURE_WORDS.only);
  assert.equal(pictureWords({ reason: "offline" }), null);
  assert.match(cloudWords({ reason: "storage_unavailable" }), /upload the pictures/);
});

const steeringState: CloudSteering = { driver: null, driverName: "", workRevision: 4, instructions: [], canPropose: true, canDecide: false };

test("guidance names its pictures, and an older server's refusal of several sends the first alone", async () => {
  const sent: Record<string, unknown>[] = [];
  let refuseSeveral = false;
  let n = 0;
  const actions = guidance(() => ({ work: WORK, agent: null, steering: steeringState }), () => ids(50 + (n += 1)), async (_action, body) => {
    sent.push(body);
    if (refuseSeveral && (body.selection as { pictures?: unknown })?.pictures) throw { reason: "invalid_instruction" };
  });
  assert.deepEqual(await actions.propose("Match this spacing", [ids(1), ids(2)]), { firstOnly: false });
  assert.deepEqual(sent[0]?.selection, { picture: ids(1), pictures: [ids(1), ids(2)] });
  assert.equal(sent[0]?.kind, "guidance");
  refuseSeveral = true;
  assert.deepEqual(await actions.propose("And this one", [ids(3), ids(4)]), { firstOnly: true });
  assert.deepEqual(sent[2]?.selection, { picture: ids(3) });
  assert.equal(sent[2]?.instruction, sent[1]?.instruction, "the retry keeps the same instruction id");
  // Words alone carry no selection; one picture never names `pictures`.
  await actions.propose("Words only");
  assert.equal("selection" in sent[3]!, false);
  await actions.propose("One picture", [ids(5)]);
  assert.deepEqual(sent[4]?.selection, { picture: ids(5) });
});
