import { describe, it, expect } from "vitest";

let characterId = "";

describe("Character API", () => {
  it("should get all characters", async () => {
    const res = await globalThis.request.get("/character");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    if (res.body.length > 0) characterId = res.body[0].id;
  });

  it("should get a character by id", async () => {
    if (!characterId) return;
    const res = await globalThis.request.get(`/character/${characterId}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(characterId);
  });
});
