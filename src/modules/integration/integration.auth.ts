import {
    createHash,
    randomUUID,
    timingSafeEqual,
} from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import {
    getIntegrationConfig,
    INTEGRATION_AUDIENCE,
    INTEGRATION_ISSUER,
    INTEGRATION_MAX_TOKEN_TTL_SECONDS,
    INTEGRATION_SCOPES,
    INTEGRATION_TOKEN_TYPE,
    type IntegrationScope,
} from "./integration.config.js";
import { IntegrationError } from "./integration.errors.js";
import type { TokenRequest } from "./integration.validation.js";

function safeEqual(left: string, right: string): boolean {
    const leftHash = createHash("sha256").update(left, "utf8").digest();
    const rightHash = createHash("sha256").update(right, "utf8").digest();
    return timingSafeEqual(leftHash, rightHash);
}

function isIntegrationScope(value: unknown): value is IntegrationScope {
    return (
        typeof value === "string" &&
        (INTEGRATION_SCOPES as readonly string[]).includes(value)
    );
}

export interface IssuedIntegrationToken {
    accessToken: string;
    tokenType: "Bearer";
    expiresIn: number;
    scopes: IntegrationScope[];
    issuedAt: string;
}

/**
 * Exchanges integration client credentials for a short-lived, scoped JWT.
 * Uses its own signing secret, issuer, audience, subject and token type.
 */
export async function issueIntegrationToken(
    input: TokenRequest
): Promise<IssuedIntegrationToken> {
    const config = getIntegrationConfig();

    const idMatches = safeEqual(input.clientId, config.clientId);
    const secretMatches = safeEqual(input.clientSecret, config.clientSecret);

    if (!idMatches || !secretMatches) {
        throw new IntegrationError(
            401,
            "AUTH_INVALID_CLIENT",
            "Invalid integration client credentials"
        );
    }

    let scopes: IntegrationScope[] = [...config.scopes];

    if (input.scopes && input.scopes.length > 0) {
        const requested = Array.from(new Set(input.scopes));
        if (requested.some((scope) => !config.scopes.includes(scope))) {
            throw new IntegrationError(
                403,
                "AUTH_SCOPE_NOT_GRANTED",
                "Requested scope is not granted to this integration client"
            );
        }
        scopes = requested;
    }

    if (scopes.length === 0) {
        throw new IntegrationError(
            403,
            "AUTH_SCOPE_NOT_GRANTED",
            "No scopes are granted to this integration client"
        );
    }

    const ttlSeconds = config.tokenTtlSeconds;
    const tokenId = randomUUID();

    const accessToken = jwt.sign(
        {
            typ: INTEGRATION_TOKEN_TYPE,
            scopes,
            jti: tokenId,
        },
        config.tokenSecret,
        {
            algorithm: "HS256",
            expiresIn: ttlSeconds,
            issuer: INTEGRATION_ISSUER,
            audience: INTEGRATION_AUDIENCE,
            subject: config.clientId,
        }
    );

    return {
        accessToken,
        tokenType: "Bearer",
        expiresIn: ttlSeconds,
        scopes,
        issuedAt: new Date().toISOString(),
    };
}

function extractBearerToken(req: Request): string | null {
    const authorization = req.headers.authorization;
    if (!authorization) return null;
    if (!authorization.startsWith("Bearer ")) return null;
    const token = authorization.slice("Bearer ".length);
    if (!token || token.includes(" ")) return null;
    return token;
}

/**
 * Verifies integration access tokens only. Human user/admin JWTs use
 * different secrets, claims, issuer and audience and will be rejected.
 */
export const authenticateIntegration: RequestHandler = (
    req: Request,
    _res: Response,
    next: NextFunction
) => {
    try {
        const authorization = req.headers.authorization;
        if (!authorization) {
            throw new IntegrationError(
                401,
                "AUTH_MISSING_TOKEN",
                "Integration access token is required"
            );
        }

        const token = extractBearerToken(req);
        if (!token) {
            throw new IntegrationError(
                401,
                "AUTH_INVALID_TOKEN",
                "Invalid integration access token"
            );
        }

        let config;
        try {
            config = getIntegrationConfig();
        } catch {
            throw new IntegrationError(
                503,
                "AUTH_NOT_CONFIGURED",
                "Integration authentication is not configured"
            );
        }

        let payload: JwtPayload;
        try {
            const decoded = jwt.verify(token, config.tokenSecret, {
                algorithms: ["HS256"],
                issuer: INTEGRATION_ISSUER,
                audience: INTEGRATION_AUDIENCE,
            });
            if (typeof decoded === "string" || !decoded) {
                throw new Error("Invalid payload");
            }
            payload = decoded;
        } catch (error) {
            if (
                error &&
                typeof error === "object" &&
                "name" in error &&
                (error as { name?: unknown }).name === "TokenExpiredError"
            ) {
                throw new IntegrationError(
                    401,
                    "AUTH_TOKEN_EXPIRED",
                    "Integration access token has expired"
                );
            }
            throw new IntegrationError(
                401,
                "AUTH_INVALID_TOKEN",
                "Invalid integration access token"
            );
        }

        if (
            payload.typ !== INTEGRATION_TOKEN_TYPE ||
            payload.sub !== config.clientId ||
            typeof payload.jti !== "string" ||
            payload.jti.length === 0 ||
            !Array.isArray(payload.scopes) ||
            typeof payload.iat !== "number" ||
            typeof payload.exp !== "number"
        ) {
            throw new IntegrationError(
                401,
                "AUTH_INVALID_TOKEN",
                "Invalid integration access token"
            );
        }

        // Defense in depth: never accept a token longer-lived than 15 minutes.
        if (payload.exp - payload.iat > INTEGRATION_MAX_TOKEN_TTL_SECONDS) {
            throw new IntegrationError(
                401,
                "AUTH_INVALID_TOKEN",
                "Invalid integration access token"
            );
        }

        if (payload.scopes.length === 0) {
            throw new IntegrationError(
                401,
                "AUTH_INVALID_TOKEN",
                "Invalid integration access token"
            );
        }

        const scopes: IntegrationScope[] = [];
        for (const rawScope of payload.scopes) {
            if (!isIntegrationScope(rawScope)) {
                throw new IntegrationError(
                    401,
                    "AUTH_INVALID_TOKEN",
                    "Invalid integration access token"
                );
            }
            // A scope removed from the client configuration is revoked.
            if (!config.scopes.includes(rawScope)) {
                throw new IntegrationError(
                    401,
                    "AUTH_INVALID_TOKEN",
                    "Invalid integration access token"
                );
            }
            if (!scopes.includes(rawScope)) {
                scopes.push(rawScope);
            }
        }

        req.integration = {
            clientId: config.clientId,
            scopes,
            tokenId: payload.jti,
        };

        next();
    } catch (error) {
        next(error);
    }
};

export const requireScope =
    (requiredScope: IntegrationScope): RequestHandler =>
    (req: Request, _res: Response, next: NextFunction) => {
        if (!req.integration) {
            return next(
                new IntegrationError(
                    401,
                    "AUTH_MISSING_TOKEN",
                    "Integration access token is required"
                )
            );
        }

        if (!req.integration.scopes.includes(requiredScope)) {
            return next(
                new IntegrationError(
                    403,
                    "AUTH_INSUFFICIENT_SCOPE",
                    "Integration token does not have the required scope",
                    [{ path: "scope", message: `Required scope: ${requiredScope}` }]
                )
            );
        }

        next();
    };

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
    const requestId = randomUUID();
    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    next();
};

export const integrationSecurityHeaders: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'"
    );
    next();
};

const REQUEST_TIMEOUT_MS = 10_000;

export const requestTimeoutMiddleware =
    (timeoutMs: number = REQUEST_TIMEOUT_MS): RequestHandler =>
    (_req, res, next) => {
        const timer = setTimeout(() => {
            if (!res.headersSent) {
                next(
                    new IntegrationError(
                        504,
                        "REQUEST_TIMEOUT",
                        "Request timed out"
                    )
                );
            }
        }, timeoutMs);

        timer.unref();

        const clear = () => clearTimeout(timer);
        res.on("finish", clear);
        res.on("close", clear);
        next();
    };

interface RateBucket {
    count: number;
    resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();
const MAX_RATE_BUCKETS = 10_000;

export interface RateLimitOptions {
    windowMs: number;
    max: number;
    name: string;
    key: (req: Request) => string;
}

export const rateLimitMiddleware =
    (options: RateLimitOptions): RequestHandler =>
    (req, res, next) => {
        const now = Date.now();

        if (rateBuckets.size > MAX_RATE_BUCKETS) {
            for (const [key, bucket] of rateBuckets) {
                if (bucket.resetAt <= now) {
                    rateBuckets.delete(key);
                }
            }
        }

        const key = `${options.name}:${options.key(req)}`;
        let bucket = rateBuckets.get(key);

        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + options.windowMs };
            rateBuckets.set(key, bucket);
        }

        bucket.count += 1;
        const remaining = Math.max(0, options.max - bucket.count);
        const resetSeconds = Math.ceil(bucket.resetAt / 1000);

        res.setHeader("RateLimit-Limit", String(options.max));
        res.setHeader("RateLimit-Remaining", String(remaining));
        res.setHeader("RateLimit-Reset", String(resetSeconds));

        if (bucket.count > options.max) {
            res.setHeader(
                "Retry-After",
                String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)))
            );
            return next(
                new IntegrationError(
                    429,
                    "RATE_LIMITED",
                    "Too many requests. Please retry later."
                )
            );
        }

        next();
    };

const clientIp = (req: Request): string => req.ip ?? "unknown";

export const ipRateLimit = rateLimitMiddleware({
    name: "integration:ip",
    windowMs: 60_000,
    max: 120,
    key: clientIp,
});

export const tokenRateLimit = rateLimitMiddleware({
    name: "integration:token",
    windowMs: 60_000,
    max: 10,
    key: clientIp,
});

export const clientRateLimit = rateLimitMiddleware({
    name: "integration:client",
    windowMs: 60_000,
    max: 120,
    key: (req) => req.integration?.clientId ?? clientIp(req),
});
