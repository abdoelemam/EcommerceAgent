import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

export type IntegrationErrorCode =
    | "AUTH_MISSING_TOKEN"
    | "AUTH_INVALID_TOKEN"
    | "AUTH_TOKEN_EXPIRED"
    | "AUTH_INVALID_CLIENT"
    | "AUTH_SCOPE_NOT_GRANTED"
    | "AUTH_INSUFFICIENT_SCOPE"
    | "AUTH_NOT_CONFIGURED"
    | "VALIDATION_ERROR"
    | "INVALID_IDENTIFIER"
    | "NOT_FOUND"
    | "PAYLOAD_TOO_LARGE"
    | "RATE_LIMITED"
    | "REQUEST_TIMEOUT"
    | "DATABASE_UNAVAILABLE"
    | "INTERNAL_ERROR";

export interface IntegrationErrorDetail {
    path: string;
    message: string;
}

export class IntegrationError extends Error {
    statusCode: number;
    code: IntegrationErrorCode;
    details?: IntegrationErrorDetail[];

    constructor(
        statusCode: number,
        code: IntegrationErrorCode,
        message: string,
        details?: IntegrationErrorDetail[]
    ) {
        super(message);
        this.name = "IntegrationError";
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

export const integrationNotFound: RequestHandler = (req, _res, next) => {
    next(
        new IntegrationError(
            404,
            "NOT_FOUND",
            `Integration endpoint not found: ${req.method} ${req.path}`
        )
    );
};

function isDatabaseUnavailable(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const name = (error as { name?: unknown }).name;
    const message = (error as { message?: unknown }).message;
    if (
        name === "MongooseServerSelectionError" ||
        name === "MongoServerSelectionError" ||
        name === "MongoNetworkError" ||
        name === "MongoNetworkTimeoutError" ||
        name === "MongoNotConnectedError"
    ) {
        return true;
    }
    return (
        typeof message === "string" &&
        (message.includes("Client must be connected") ||
            (message.includes("Cannot call") &&
                message.includes("before initial connection")))
    );
}

function logInternalError(requestId: string, error: unknown) {
    if (process.env.NODE_ENV === "test") return;
    const name =
        error && typeof error === "object" && "name" in error
            ? String((error as { name?: unknown }).name)
            : "UnknownError";
    console.error(
        JSON.stringify({
            event: "integration_error",
            requestId,
            errorName: name,
        })
    );
}

export const integrationErrorHandler: ErrorRequestHandler = (
    error,
    req,
    res,
    next
) => {
    if (res.headersSent) {
        return next(error);
    }

    const requestId = req.requestId ?? "unknown";

    let integrationError: IntegrationError;

    if (error instanceof IntegrationError) {
        integrationError = error;
    } else if (error instanceof ZodError) {
        integrationError = new IntegrationError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            error.issues.map((issue) => ({
                path: issue.path.map(String).join("."),
                message: issue.message,
            }))
        );
    } else if (
        error &&
        typeof error === "object" &&
        "type" in error &&
        (error as { type?: unknown }).type === "entity.too.large"
    ) {
        integrationError = new IntegrationError(
            413,
            "PAYLOAD_TOO_LARGE",
            "Request body is too large"
        );
    } else if (
        error instanceof SyntaxError ||
        (error &&
            typeof error === "object" &&
            "type" in error &&
            (error as { type?: unknown }).type === "entity.parse.failed")
    ) {
        integrationError = new IntegrationError(
            400,
            "VALIDATION_ERROR",
            "Malformed JSON request body"
        );
    } else if (
        error &&
        typeof error === "object" &&
        "name" in error &&
        ((error as { name?: unknown }).name === "CastError" ||
            (error as { name?: unknown }).name === "BSONError")
    ) {
        integrationError = new IntegrationError(
            400,
            "INVALID_IDENTIFIER",
            "Invalid identifier"
        );
    } else if (isDatabaseUnavailable(error)) {
        integrationError = new IntegrationError(
            503,
            "DATABASE_UNAVAILABLE",
            "Database is temporarily unavailable"
        );
    } else {
        logInternalError(requestId, error);
        integrationError = new IntegrationError(
            500,
            "INTERNAL_ERROR",
            "An internal error occurred"
        );
    }

    return res.status(integrationError.statusCode).json({
        error: {
            code: integrationError.code,
            message: integrationError.message,
            requestId,
            ...(integrationError.details && integrationError.details.length > 0
                ? { details: integrationError.details }
                : {}),
        },
    });
};
