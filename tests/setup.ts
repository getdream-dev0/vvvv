import dotenv from "dotenv";
import supertest from "supertest";
import { beforeAll } from "vitest";

dotenv.config();

const request = supertest(`http://localhost:${process.env.PORT || 4000}`);

beforeAll(async () => {
  const testUser = {
    email: process.env.TEST_EMAIL,
    password: process.env.TEST_PASSWORD,
  };
  const res = await request.post("/auth/login").send(testUser);
  if (res.status !== 200 || !res.body.access_token) {
    throw new Error("Failed to get access token");
  }

  globalThis.accessToken = res.body.access_token;
  globalThis.request = request;
});
