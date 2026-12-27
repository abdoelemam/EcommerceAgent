import type { NextFunction, Request, Response } from "express";
import { z, type ZodType } from "zod";
import { OrderStatus } from "../../model/order.model.js";
import {
    INTEGRATION_SCOPES,
    type IntegrationScope,
} from "./integration.config.js";
import {
    isValidDateOnly,
    isValidFilterDate,
    isValidTimezone,
    parseFilterDate,
    validateDateRange,
} from "./integration.date.js";
import { IntegrationError } from "./integration.errors.js";

const objectIdSchema = z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, "Must be a valid MongoDB ObjectId");

const filterDateSchema = z
    .string()
    .max(40)
    .refine(isValidFilterDate, "Must be YYYY-MM-DD or an ISO-8601 datetime with timezone");

const optionalBooleanQuery = z.preprocess((value) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
        if (value === "true") return true;
        if (value === "false") return false;
    }
    return value;
}, z.boolean().optional());

const pageSchema = z.coerce.number().int().min(1).max(10_000).default(1);
const limitSchema = (max: number, defaultValue: number) =>
    z.coerce.number().int().min(1).max(max).default(defaultValue);

const emptyQuerySchema = z.strictObject({});

export const tokenRequestSchema = z.strictObject({
    clientId: z.string().trim().min(1).max(128),
    clientSecret: z.string().min(1).max(512),
    scopes: z
        .array(z.enum(INTEGRATION_SCOPES))
        .min(1)
        .max(INTEGRATION_SCOPES.length)
        .optional(),
});

export type TokenRequest = z.infer<typeof tokenRequestSchema>;

export const productParamsSchema = z.strictObject({
    id: objectIdSchema,
});

export { emptyQuerySchema };

export type ProductParams = z.infer<typeof productParamsSchema>;

const productSortSchema = z.enum([
    "name",
    "-name",
    "price",
    "-price",
    "finalPrice",
    "-finalPrice",
    "createdAt",
    "-createdAt",
]);

export const productsQuerySchema = z.strictObject({
    page: pageSchema,
    limit: limitSchema(100, 20),
    search: z.string().trim().min(1).max(100).optional(),
    categoryId: objectIdSchema.optional(),
    brandId: objectIdSchema.optional(),
    inStock: optionalBooleanQuery,
    lowStockThreshold: z.coerce.number().int().min(0).max(100_000).optional(),
    sort: productSortSchema.default("-createdAt"),
});

export type ProductsQuery = z.infer<typeof productsQuerySchema>;

export const lowStockQuerySchema = z.strictObject({
    threshold: z.coerce.number().int().min(0).max(100_000).default(5),
    limit: limitSchema(200, 100),
});

export type LowStockQuery = z.infer<typeof lowStockQuerySchema>;

const orderStatusSchema = z.enum([
    OrderStatus.pending,
    OrderStatus.processing,
    OrderStatus.shipped,
    OrderStatus.delivered,
    OrderStatus.cancelled,
]);

export const ordersQuerySchema = z
    .strictObject({
        page: pageSchema,
        limit: limitSchema(100, 20),
        from: filterDateSchema.optional(),
        to: filterDateSchema.optional(),
        status: orderStatusSchema.optional(),
        isPaid: optionalBooleanQuery,
    })
    .superRefine((data, ctx) => {
        if (!data.from || !data.to) return;
        const from = parseFilterDate(data.from, "start");
        const to = parseFilterDate(data.to, "end");
        if (!from || !to) return;
        const rangeError = validateDateRange(from, to);
        if (rangeError) {
            ctx.addIssue({ code: "custom", path: ["from"], message: rangeError });
        }
    });

export type OrdersQuery = z.infer<typeof ordersQuerySchema>;

export const analyticsSalesQuerySchema = z
    .strictObject({
        from: filterDateSchema.optional(),
        to: filterDateSchema.optional(),
        groupBy: z.enum(["day", "week", "month"]).default("day"),
    })
    .superRefine((data, ctx) => {
        if (!data.from || !data.to) return;
        const from = parseFilterDate(data.from, "start");
        const to = parseFilterDate(data.to, "end");
        if (!from || !to) return;
        const rangeError = validateDateRange(from, to);
        if (rangeError) {
            ctx.addIssue({ code: "custom", path: ["from"], message: rangeError });
        }
    });

export type AnalyticsSalesQuery = z.infer<typeof analyticsSalesQuerySchema>;

export const dailyReportQuerySchema = z.strictObject({
    date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
        .refine(isValidDateOnly, "Invalid calendar date"),
    timezone: z
        .string()
        .min(1)
        .max(64)
        .refine(isValidTimezone, "Invalid IANA timezone")
        .default("Africa/Cairo"),
    lowStockThreshold: z.coerce.number().int().min(0).max(100_000).default(5),
});

export type DailyReportQuery = z.infer<typeof dailyReportQuerySchema>;

type ValidatedKey = "params" | "query" | "body";

export interface IntegrationValidationSchemas {
    params?: ZodType;
    query?: ZodType;
    body?: ZodType;
}

/**
 * Validates with strict Zod schemas, then replaces request.params/query/body
 * with the parsed output and also exposes it on req.integrationValidated.
 */
export const validateIntegration =
    (schemas: IntegrationValidationSchemas) =>
    (req: Request, _res: Response, next: NextFunction) => {
        const errors: Array<{ path: string; message: string }> = [];
        const parsedValues: Partial<Record<ValidatedKey, unknown>> = {};

        for (const key of ["params", "query", "body"] as const) {
            const schema = schemas[key];
            if (!schema) continue;

            const result = schema.safeParse(req[key]);
            if (!result.success) {
                for (const issue of result.error.issues) {
                    errors.push({
                        path: [key, ...issue.path.map(String)].join("."),
                        message: issue.message,
                    });
                }
            } else {
                parsedValues[key] = result.data;
            }
        }

        if (errors.length > 0) {
            return next(
                new IntegrationError(
                    400,
                    "VALIDATION_ERROR",
                    "Request validation failed",
                    errors
                )
            );
        }

        for (const key of Object.keys(parsedValues) as ValidatedKey[]) {
            Object.defineProperty(req, key, {
                value: parsedValues[key],
                writable: true,
                configurable: true,
                enumerable: true,
            });
        }

        req.integrationValidated = {
            ...(req.integrationValidated ?? {}),
            ...parsedValues,
        };

        next();
    };

export type { IntegrationScope };
