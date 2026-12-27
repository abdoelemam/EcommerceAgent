import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import {
    apiRequest,
    getAccessToken,
    setIntegrationEnv,
    signHumanAdminToken,
    signIntegrationToken,
    startTestServer,
    TEST_CLIENT_ID,
    TEST_CLIENT_SECRET,
    TEST_TOKEN_SECRET,
    type TestServer,
} from "./helpers.js";

let server: TestServer;

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
});

after(async () => {
    await server.close();
});

test("rejects requests without a token", async () => {
    const response = await apiRequest(server.baseUrl, "/products");
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "AUTH_MISSING_TOKEN");
});

test("rejects a human admin JWT on integration routes", async () => {
    const adminToken = signHumanAdminToken();
    const response = await apiRequest(server.baseUrl, "/products", {
        token: adminToken,
    });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "AUTH_INVALID_TOKEN");
});

test("rejects malformed and wrongly signed tokens", async () => {
    const malformed = await apiRequest(server.baseUrl, "/products", {
        token: "not-a-jwt",
    });
    assert.equal(malformed.status, 401);
    assert.equal(malformed.body.error.code, "AUTH_INVALID_TOKEN");

    const wrongSecret = await apiRequest(server.baseUrl, "/products", {
        token: signIntegrationToken({ secret: "wrong-secret-0123456789abcdef0123456789" }),
    });
    assert.equal(wrongSecret.status, 401);
    assert.equal(wrongSecret.body.error.code, "AUTH_INVALID_TOKEN");
});

test("rejects tokens with wrong issuer, audience, subject or type", async () => {
    const variants = [
        signIntegrationToken({ issuer: "another-issuer" }),
        signIntegrationToken({ audience: "another-audience" }),
        signIntegrationToken({ subject: "another-client" }),
        signIntegrationToken({ typ: "access" }),
    ];
    for (const token of variants) {
        const response = await apiRequest(server.baseUrl, "/products", { token });
        assert.equal(response.status, 401);
        assert.equal(response.body.error.code, "AUTH_INVALID_TOKEN");
    }
});

test("rejects expired integration tokens", async () => {
    const token = signIntegrationToken({ expiresIn: -10 });
    const response = await apiRequest(server.baseUrl, "/products", { token });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "AUTH_TOKEN_EXPIRED");
});

test("rejects tokens longer than 15 minutes even with a valid signature", async () => {
    const token = signIntegrationToken({ expiresIn: 901 });
    const response = await apiRequest(server.baseUrl, "/products", { token });
    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, "AUTH_INVALID_TOKEN");
});

test("issues short-lived scoped tokens via client credentials", async () => {
    const response = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: TEST_CLIENT_SECRET,
        },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.tokenType, "Bearer");
    assert.ok(response.body.data.expiresIn <= 900);
    assert.ok(response.body.data.expiresIn > 0);
    assert.deepEqual(response.body.data.scopes, [
        "catalog:read",
        "orders:read",
        "analytics:read",
        "inventory:read",
        "health:read",
    ]);
    assert.equal(typeof response.body.data.accessToken, "string");
    assert.equal(JSON.stringify(response.body).includes(TEST_CLIENT_SECRET), false);
    assert.equal(JSON.stringify(response.body).includes(TEST_TOKEN_SECRET), false);
});

test("token endpoint accepts a requested least-privilege subset", async () => {
    const response = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: TEST_CLIENT_SECRET,
            scopes: ["catalog:read"],
        },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.scopes, ["catalog:read"]);

    const withSubsetToken = await apiRequest(server.baseUrl, "/products?limit=999", {
        token: response.body.data.accessToken,
    });
    assert.equal(withSubsetToken.status, 400);
    assert.equal(withSubsetToken.body.error.code, "VALIDATION_ERROR");
});

test("token endpoint rejects invalid credentials and unknown fields", async () => {
    const badSecret = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: "wrong-secret-0123456789abcdef0123456789",
        },
    });
    assert.equal(badSecret.status, 401);
    assert.equal(badSecret.body.error.code, "AUTH_INVALID_CLIENT");

    const badClient = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: "another-client",
            clientSecret: TEST_CLIENT_SECRET,
        },
    });
    assert.equal(badClient.status, 401);

    const unknownField = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: TEST_CLIENT_SECRET,
            role: "admin",
        },
    });
    assert.equal(unknownField.status, 400);
    assert.equal(unknownField.body.error.code, "VALIDATION_ERROR");

    const unknownScope = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: TEST_CLIENT_SECRET,
            scopes: ["admin:write"],
        },
    });
    assert.equal(unknownScope.status, 400);
    assert.equal(unknownScope.body.error.code, "VALIDATION_ERROR");
});

test("every route rejects unexpected query fields and malformed or oversized bodies", async () => {
    const token = signIntegrationToken();

    const tokenQuery = await apiRequest(server.baseUrl, "/auth/token?role=admin", {
        method: "POST",
        body: { clientId: TEST_CLIENT_ID, clientSecret: TEST_CLIENT_SECRET },
    });
    assert.equal(tokenQuery.status, 400);
    assert.equal(tokenQuery.body.error.code, "VALIDATION_ERROR");

    const detailQuery = await apiRequest(
        server.baseUrl,
        "/products/aaaaaaaaaaaaaaaaaaaaaaaa?include=createdBy",
        { token }
    );
    assert.equal(detailQuery.status, 400);
    assert.equal(detailQuery.body.error.code, "VALIDATION_ERROR");

    const healthQuery = await apiRequest(server.baseUrl, "/health?details=all", { token });
    assert.equal(healthQuery.status, 400);
    assert.equal(healthQuery.body.error.code, "VALIDATION_ERROR");

    const malformed = await fetch(`${server.baseUrl}/integration/v1/auth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
    });
    assert.equal(malformed.status, 400);
    const malformedBody = (await malformed.json()) as any;
    assert.equal(malformedBody.error.code, "VALIDATION_ERROR");

    const oversized = await apiRequest(server.baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: "a".repeat(20_000),
            clientSecret: TEST_CLIENT_SECRET,
        },
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.body.error.code, "PAYLOAD_TOO_LARGE");
});

test("missing scopes are rejected per endpoint", async () => {
    const token = signIntegrationToken({ scopes: ["catalog:read"] });

    const products = await apiRequest(server.baseUrl, "/products?limit=999", { token });
    assert.equal(products.status, 400);
    assert.equal(products.body.error.code, "VALIDATION_ERROR");

    const orders = await apiRequest(server.baseUrl, "/orders", { token });
    assert.equal(orders.status, 403);
    assert.equal(orders.body.error.code, "AUTH_INSUFFICIENT_SCOPE");

    const analytics = await apiRequest(server.baseUrl, "/analytics/sales", { token });
    assert.equal(analytics.status, 403);

    const lowStock = await apiRequest(server.baseUrl, "/analytics/low-stock", { token });
    assert.equal(lowStock.status, 403);

    const health = await apiRequest(server.baseUrl, "/health", { token });
    assert.equal(health.status, 403);
});

test("a token obtained from client credentials passes authentication", async () => {
    const token = await getAccessToken(server.baseUrl);
    const response = await apiRequest(server.baseUrl, "/products?limit=999", { token });
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, "VALIDATION_ERROR");
});

test("integration API has no write endpoints", async () => {
    const token = signIntegrationToken();
    const attempts = [
        { method: "POST", path: "/products" },
        { method: "PUT", path: "/products/aaaaaaaaaaaaaaaaaaaaaaaa" },
        { method: "PATCH", path: "/products/aaaaaaaaaaaaaaaaaaaaaaaa" },
        { method: "DELETE", path: "/products/aaaaaaaaaaaaaaaaaaaaaaaa" },
        { method: "PATCH", path: "/orders/aaaaaaaaaaaaaaaaaaaaaaaa/status" },
        { method: "POST", path: "/coupons" },
    ];

    for (const attempt of attempts) {
        const response = await apiRequest(server.baseUrl, attempt.path, {
            method: attempt.method,
            token,
        });
        assert.equal(response.status, 404);
        assert.equal(response.body.error.code, "NOT_FOUND");
    }
});
