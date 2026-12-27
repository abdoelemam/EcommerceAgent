import type { NextFunction, Request, Response } from "express";

/**
 * Audit log for integration requests.
 * Logs only safe metadata: never headers, tokens, query strings, request
 * bodies, or response bodies.
 */
export const auditLogMiddleware = (
    req: Request,
    res: Response,
    next: NextFunction
) => {
    const startedAt = process.hrtime.bigint();

    res.on("finish", () => {
        if (process.env.NODE_ENV === "test") {
            return;
        }

        const durationMs =
            Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        const routePath = req.route?.path
            ? `${req.baseUrl}${String(req.route.path)}`
            : `${req.baseUrl}${req.path}`;

        console.log(
            JSON.stringify({
                event: "integration_audit",
                timestamp: new Date().toISOString(),
                requestId: req.requestId ?? null,
                method: req.method,
                path: routePath,
                statusCode: res.statusCode,
                durationMs: Math.round(durationMs * 100) / 100,
                clientId: req.integration?.clientId ?? null,
                scopes: req.integration?.scopes ?? [],
                ip: req.ip ?? null,
            })
        );
    });

    next();
};
