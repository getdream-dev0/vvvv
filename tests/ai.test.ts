import { describe, it, expect } from "vitest";

describe("Chat API", () => {
  it("should generate text", async () => {
    const res = await globalThis.request
      .post("/chat/text")
      .set("Authorization", `Bearer ${globalThis.accessToken}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Text is generated.");
  });
});

describe("Image API", () => {
  it("should generate image", async () => {
    const res = await globalThis.request
      .post("/image/generate")
      .set("Authorization", `Bearer ${globalThis.accessToken}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Image is generated.");
  });
});
