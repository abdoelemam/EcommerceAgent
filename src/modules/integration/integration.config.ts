import { z } from "zod";
import { IntegrationError } from "./integration.errors.js";

export const INTEGRATION_SCOPES = [
    "catalog:read",
    "orders:read",
    "analytics:read",
    "inventory:read",
    "health:read",
] as const;

export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

export const INTEGRATION_ISSUER = "ecommercepro-integration";
export const INTEGRATION_AUDIENCE = "ecommercepro-integration-api";
export const INTEGRATION_TOKEN_TYPE = "integration_access";
export const INTEGRATION_MAX_TOKEN_TTL_SECONDS = 900;

const scopeSchema = z.enum(INTEGRATION_SCOPES);

const envSchema = z.object({
    INTEGRATION_CLIENT_ID: z.string().trim().min(3).max(128),
    INTEGRATION_CLIENT_SECRET: z.string().min(32).max(512),
    INTEGRATION_TOKEN_SECRET: z.string().min(32).max(512),
    INTEGRATION_CLIENT_SCOPES: z.string().min(1).max(512),
});

export interface IntegrationConfig {
    clientId: string;
    clientSecret: string;
    tokenSecret: string;
    scopes: IntegrationScope[];
    tokenTtlSeconds: number;
}

const configError = () =>
    new IntegrationError(
        503,
        "AUTH_NOT_CONFIGURED",
        "Integration authentication is not configured"
    );

function parseScopes(raw: string): IntegrationScope[] {
    const requested = raw
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean);

    if (requested.length === 0) {
        throw configError();
    }

    const parsed: IntegrationScope[] = [];
    for (const scope of requested) {
        const result = scopeSchema.safeParse(scope);
        if (!result.success) {
            throw configError();
        }
        if (!parsed.includes(result.data)) {
            parsed.push(result.data);
        }
    }

    return parsed;
}

function parseTtl(raw: string | undefined): number {
    if (raw === undefined || raw.trim() === "") {
        return INTEGRATION_MAX_TOKEN_TTL_SECONDS;
    }

    const value = Number(raw);
    if (
        !Number.isInteger(value) ||
        value < 60 ||
        value > INTEGRATION_MAX_TOKEN_TTL_SECONDS
    ) {
        throw configError();
    }

    return value;
}

/**
 * Reads integration credentials from environment variables on every call.
 * No secret is ever hard-coded, persisted, or logged.
 */
export function getIntegrationConfig(): IntegrationConfig {
    const result = envSchema.safeParse({
        INTEGRATION_CLIENT_ID: process.env.INTEGRATION_CLIENT_ID,
        INTEGRATION_CLIENT_SECRET: process.env.INTEGRATION_CLIENT_SECRET,
        INTEGRATION_TOKEN_SECRET: process.env.INTEGRATION_TOKEN_SECRET,
        INTEGRATION_CLIENT_SCOPES: process.env.INTEGRATION_CLIENT_SCOPES,
    });

    if (!result.success) {
        throw configError();
    }

    const env = result.data;
    const tokenSecret = env.INTEGRATION_TOKEN_SECRET;

    // Ensure the dedicated integration signing secret is not one of the
    // existing human user/admin JWT secrets.
    const forbiddenSecrets = [
        process.env.access_signiture_admin,
        process.env.access_signiture_user,
        process.env.refresh_signiture_admin,
        process.env.refresh_signiture_user,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);

    if (
        forbiddenSecrets.includes(tokenSecret) ||
        env.INTEGRATION_CLIENT_SECRET === tokenSecret
    ) {
        throw configError();
    }

    return {
        clientId: env.INTEGRATION_CLIENT_ID,
        clientSecret: env.INTEGRATION_CLIENT_SECRET,
        tokenSecret,
        scopes: parseScopes(env.INTEGRATION_CLIENT_SCOPES),
        tokenTtlSeconds: parseTtl(process.env.INTEGRATION_TOKEN_TTL_SECONDS),
    };
}
