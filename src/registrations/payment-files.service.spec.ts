import assert from "node:assert/strict";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fakeConfig, rejectsWith } from "../testing/fakes.js";
import { PaymentFilesService, SCREENSHOT_TYPE } from "./payment-files.service.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const file = (buffer: Buffer, mimetype = "image/png") => ({ buffer, mimetype, size: buffer.length }) as Express.Multer.File;

const build = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "npsi-pay-"));
  const service = new PaymentFilesService(fakeConfig({ uploadsDir: path.join(root, "uploads"), paymentsDir: path.join(root, "payments") }));
  return { service, dir: path.join(root, "payments") };
};

test("payment screenshots: only real JPG / PNG / WEBP; saved under the owner's name, claimed and read back only by them", async () => {
  const { service, dir } = await build();
  await rejectsWith(service.save("u-1", undefined), 400, SCREENSHOT_TYPE);
  await rejectsWith(service.save("u-1", file(Buffer.from("not an image at all"))), 400, SCREENSHOT_TYPE);
  await rejectsWith(service.save("u-1", file(PNG, "image/jpeg")), 400, SCREENSHOT_TYPE);
  const name = await service.save("u-1", file(PNG));
  assert.match(name, /^u-1\.[0-9a-f-]{36}\.png$/);
  assert.deepEqual(await readdir(dir), [name]);
  assert.equal(await service.claim("u-1", name), name);
  await rejectsWith(service.claim("u-2", name), 400, /upload the payment screenshot again/);
  await rejectsWith(service.claim("u-1", "u-1.00000000-0000-4000-8000-000000000000.png"), 400, /again/);
  const read = await service.read(name);
  assert.deepEqual([read.mime, read.buffer.equals(PNG)], ["image/png", true]);
  await rejectsWith(service.read("../etc/passwd"), 404, "Record not found");
  await rejectsWith(service.read("u-1.00000000-0000-4000-8000-000000000000.jpg"), 404, "Record not found");
  await service.remove(name);
  await service.remove("../not-a-file");
  await service.remove(null);
  assert.deepEqual(await readdir(dir), []);
});

test("payment storage inside the public uploads folder is refused", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "npsi-pay-"));
  const service = new PaymentFilesService(fakeConfig({ uploadsDir: root, paymentsDir: path.join(root, "payments") }));
  await rejectsWith(service.save("u-1", file(PNG)), 500, /outside the public uploads folder/);
});
