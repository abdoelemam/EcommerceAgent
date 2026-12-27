import express from "express";
import type { Server } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import integrationRouter from "../../src/modules/integration/integration.controller.js";

// Test databases are disposable; avoid mongoose recreating empty collections
// via automatic index builds after a test drops its database.
mongoose.set("autoIndex", false);
import {
    INTEGRATION_AUDIENCE,
    INTEGRATION_ISSUER,
    INTEGRATION_SCOPES,
    INTEGRATION_TOKEN_TYPE,
    type IntegrationScope,
} from "../../src/modules/integration/integration.config.js";

export const TEST_CLIENT_ID = "test-integration-client";
export const TEST_CLIENT_SECRET = "test-client-secret-0123456789abcdef0123456789";
export const TEST_TOKEN_SECRET = "test-token-secret-0123456789abcdef0123456789";
export const TEST_ADMIN_SECRET = "test-admin-signature-secret";
export const TEST_USER_SECRET = "test-user-signature-secret";

export function setIntegrationEnv() {
    process.env.NODE_ENV = "test";
    process.env.INTEGRATION_CLIENT_ID = TEST_CLIENT_ID;
    process.env.INTEGRATION_CLIENT_SECRET = TEST_CLIENT_SECRET;
    process.env.INTEGRATION_TOKEN_SECRET = TEST_TOKEN_SECRET;
    process.env.INTEGRATION_CLIENT_SCOPES = [...INTEGRATION_SCOPES].join(",");
    process.env.INTEGRATION_TOKEN_TTL_SECONDS = "900";
    process.env.access_signiture_admin = TEST_ADMIN_SECRET;
    process.env.access_signiture_user = TEST_USER_SECRET;
}

export interface TestServer {
    server: Server;
    baseUrl: string;
    close: () => Promise<void>;
}

export async function startTestServer(): Promise<TestServer> {
    const app = express();
    app.use("/integration/v1", integrationRouter);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new Error("Test server did not bind to a TCP port");
    }
    return {
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
            }),
    };
}

export interface ApiResponse {
    status: number;
    headers: Headers;
    body: any;
    text: string;
}

export async function apiRequest(
    baseUrl: string,
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {}
): Promise<ApiResponse> {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    const response = await fetch(`${baseUrl}/integration/v1${path}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const text = await response.text();
    let body: unknown = null;
    if (text) {
        try {
            body = JSON.parse(text);
        } catch {
            body = text;
        }
    }
    return { status: response.status, headers: response.headers, body, text };
}

export async function getAccessToken(
    baseUrl: string,
    scopes?: IntegrationScope[]
): Promise<string> {
    const response = await apiRequest(baseUrl, "/auth/token", {
        method: "POST",
        body: {
            clientId: TEST_CLIENT_ID,
            clientSecret: TEST_CLIENT_SECRET,
            ...(scopes ? { scopes } : {}),
        },
    });
    if (response.status !== 200) {
        throw new Error(`Token request failed with status ${response.status}`);
    }
    return String(response.body?.data?.accessToken);
}

export function signIntegrationToken(
    options: {
        scopes?: IntegrationScope[];
        expiresIn?: number;
        secret?: string;
        issuer?: string;
        audience?: string;
        subject?: string;
        typ?: string;
    } = {}
): string {
    return jwt.sign(
        {
            typ: options.typ ?? INTEGRATION_TOKEN_TYPE,
            scopes: options.scopes ?? [...INTEGRATION_SCOPES],
            jti: randomUUID(),
        },
        options.secret ?? TEST_TOKEN_SECRET,
        {
            algorithm: "HS256",
            expiresIn: options.expiresIn ?? 900,
            issuer: options.issuer ?? INTEGRATION_ISSUER,
            audience: options.audience ?? INTEGRATION_AUDIENCE,
            subject: options.subject ?? TEST_CLIENT_ID,
        }
    );
}

export function signHumanAdminToken(): string {
    return jwt.sign(
        { id: "507f1f77bcf86cd799439011", role: "admin" },
        TEST_ADMIN_SECRET,
        { expiresIn: 900, algorithm: "HS256" }
    );
}

export async function connectTestDatabase(label: string): Promise<string> {
    const dbName = `ecommercepro_integration_test_${label}_${process.pid}_${Date.now()}`;
    await mongoose.connect(`mongodb://127.0.0.1:27017/${dbName}`);
    return dbName;
}

export async function disconnectTestDatabase(): Promise<void> {
    if (mongoose.connection.readyState === 1) {
        await mongoose.connection.dropDatabase();
    }
    await mongoose.disconnect();
}

export function assertNoKeys(value: unknown, forbiddenKeys: string[]): void {
    const seen = new Set<string>();
    const visit = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const item of node) visit(item);
            return;
        }
        for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
            seen.add(key);
            visit(child);
        }
    };
    visit(value);
    for (const key of forbiddenKeys) {
        if (seen.has(key)) {
            throw new Error(`Forbidden key found in response: ${key}`);
        }
    }
}

export function collectIds(value: unknown): Set<string> {
    const ids = new Set<string>();
    const visit = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
            for (const item of node) visit(item);
            return;
        }
        const record = node as Record<string, unknown>;
        if (typeof record.id === "string") ids.add(record.id);
        if (typeof record.productId === "string") ids.add(record.productId);
        for (const child of Object.values(record)) visit(child);
    };
    visit(value);
    return ids;
}
