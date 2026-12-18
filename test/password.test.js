import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, safeEqual } from "../lib/password.js";

describe("hashPassword", () => {
  it("produces a scrypt hash with a salt and a key", () => {
    const hash = hashPassword("correct horse");
    const parts = hash.split("$");
    assert.equal(parts.length, 3);
    assert.equal(parts[0], "scrypt");
    assert.ok(Buffer.from(parts[1], "base64").length >= 16);
    assert.ok(Buffer.from(parts[2], "base64").length >= 32);
  });

  it("salts randomly, so the same password hashes differently each time", () => {
    assert.notEqual(
      hashPassword("correct horse"),
      hashPassword("correct horse"),
    );
  });
});

describe("verifyPassword", () => {
  it("accepts the password it was made from", async () => {
    assert.equal(
      await verifyPassword("correct horse", hashPassword("correct horse")),
      true,
    );
  });

  it("refuses a different password", async () => {
    assert.equal(
      await verifyPassword("wrong horse", hashPassword("correct horse")),
      false,
    );
  });

  it("refuses an empty password", async () => {
    assert.equal(
      await verifyPassword("", hashPassword("correct horse")),
      false,
    );
  });

  it("refuses a hash of the wrong shape rather than throwing", async () => {
    for (const bad of [
      "",
      "nonsense",
      "scrypt$only-two",
      "bcrypt$a$b",
      "scrypt$$",
      null,
      undefined,
    ]) {
      assert.equal(await verifyPassword("correct horse", bad), false);
    }
  });

  it("refuses a hash whose key is the wrong length", async () => {
    assert.equal(
      await verifyPassword("correct horse", "scrypt$c2FsdA==$c2hvcnQ="),
      false,
    );
  });

  it("leaves the event loop free while it derives the key", async () => {
    const hash = hashPassword("correct horse");
    let ranMeanwhile = false;
    setImmediate(() => {
      ranMeanwhile = true;
    });

    const pending = verifyPassword("correct horse", hash);
    assert.ok(
      pending instanceof Promise,
      "verifyPassword must return a promise",
    );
    assert.equal(await pending, true);
    assert.equal(
      ranMeanwhile,
      true,
      "other work must run while scrypt is busy",
    );
  });
});

describe("safeEqual", () => {
  it("matches identical strings", () => {
    assert.equal(safeEqual("abc", "abc"), true);
  });

  it("refuses different strings", () => {
    assert.equal(safeEqual("abc", "abd"), false);
  });

  it("refuses strings of different lengths without throwing", () => {
    assert.equal(safeEqual("abc", "abcdef"), false);
    assert.equal(safeEqual("", "a"), false);
  });

  it("treats missing values as non-matching", () => {
    assert.equal(safeEqual(undefined, "a"), false);
    assert.equal(safeEqual(undefined, undefined), true);
  });
});
