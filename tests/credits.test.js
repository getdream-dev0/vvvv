import { describe, it, expect } from "vitest";

describe("Credits API", () => {
  it("should get credits balance", async () => {
    const res = await globalThis.request
      .get("/credits/balance")
      .set("Authorization", `Bearer ${globalThis.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.balance).toBeDefined();
  });

  it("should modify credits", async () => {
    const res = await globalThis.request
      .post("/credits/modify")
      .set("Authorization", `Bearer ${globalThis.accessToken}`)
      .send({ amount: 10, reason: "test" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
