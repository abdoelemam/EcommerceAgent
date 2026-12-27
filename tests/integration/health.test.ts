import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
    apiRequest,
    connectTestDatabase,
    getAccessToken,
    setIntegrationEnv,
    startTestServer,
    type TestServer,
} from "./helpers.js";

let server: TestServer;
let token: string;
let dbName: string;

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
    dbName = await connectTestDatabase("health");
    token = await getAccessToken(server.baseUrl);
});

after(async () => {
    await server.close();
    if (mongoose.connection.readyState === 1) {
        await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
});

test("GET /health reports a safe healthy response when MongoDB is reachable", async () => {
    const response = await apiRequest(server.baseUrl, "/health", { token });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, "ok");
    assert.equal(response.body.data.database, "connected");
    assert.equal(typeof response.body.data.latencyMs, "number");
    assert.equal(typeof response.body.data.checkedAt, "string");
    assert.equal(response.body.data.version, "v1");
    assert.equal(response.text.includes("mongodb://"), false);
    assert.equal(response.text.includes("127.0.0.1"), false);
    assert.equal(response.text.includes(dbName), false);
});

test("GET /health returns 503 without leaking internals when MongoDB is unavailable", async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();

    const response = await apiRequest(server.baseUrl, "/health", { token });
    assert.equal(response.status, 503);
    assert.equal(response.body.data.status, "unavailable");
    assert.equal(response.body.data.database, "disconnected");
    assert.equal(response.body.error, undefined);
    assert.equal(response.text.includes("mongodb://"), false);
    assert.equal(response.text.includes("127.0.0.1"), false);
    assert.equal(response.text.includes(dbName), false);
    assert.equal(response.text.includes("MongoServerSelectionError"), false);
    assert.equal(response.text.includes("ECONNREFUSED"), false);
});

test("data endpoints return a sanitized 503 when MongoDB is unavailable", async () => {
    const response = await apiRequest(server.baseUrl, "/products", { token });
    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, "DATABASE_UNAVAILABLE");
    assert.equal(response.text.includes("mongodb://"), false);
    assert.equal(response.text.includes("127.0.0.1"), false);
    assert.equal(response.text.includes(dbName), false);
    assert.equal(response.text.includes("Mongoose"), false);
});
