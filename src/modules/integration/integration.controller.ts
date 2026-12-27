import { Router, type NextFunction, type Request, type Response } from "express";
import express from "express";
import {
    authenticateIntegration,
    clientRateLimit,
    integrationSecurityHeaders,
    ipRateLimit,
    issueIntegrationToken,
    requestIdMiddleware,
    requestTimeoutMiddleware,
    requireScope,
    tokenRateLimit,
} from "./integration.auth.js";
import {
    integrationErrorHandler,
    integrationNotFound,
} from "./integration.errors.js";
import { auditLogMiddleware } from "./integration.logger.js";
import {
    getDailyReport,
    getHealthStatus,
    getLowStockVariants,
    getOrders,
    getProductById,
    getProducts,
    getSalesAnalytics,
} from "./integration.service.js";
import {
    analyticsSalesQuerySchema,
    dailyReportQuerySchema,
    emptyQuerySchema,
    lowStockQuerySchema,
    ordersQuerySchema,
    productParamsSchema,
    productsQuerySchema,
    tokenRequestSchema,
    validateIntegration,
    type AnalyticsSalesQuery,
    type DailyReportQuery,
    type LowStockQuery,
    type OrdersQuery,
    type ProductParams,
    type ProductsQuery,
    type TokenRequest,
} from "./integration.validation.js";

const router = Router();

function requestMeta(req: Request) {
    return {
        requestId: req.requestId ?? null,
        generatedAt: new Date().toISOString(),
    };
}

function validatedQuery<T>(req: Request): T {
    return req.integrationValidated?.query as T;
}

function validatedParams<T>(req: Request): T {
    return req.integrationValidated?.params as T;
}

function validatedBody<T>(req: Request): T {
    return req.integrationValidated?.body as T;
}

// Security, observability and request-bounding middleware
router.use(requestIdMiddleware);
router.use(integrationSecurityHeaders);
router.use(auditLogMiddleware);
router.use(requestTimeoutMiddleware(10_000));
router.use(ipRateLimit);
router.use(express.json({ limit: "16kb", strict: true }));

// Dedicated integration authentication: exchange client credentials for a
// short-lived, scoped access token. No human admin credentials are accepted.
router.post(
    "/auth/token",
    tokenRateLimit,
    validateIntegration({ query: emptyQuerySchema, body: tokenRequestSchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const body = validatedBody<TokenRequest>(req);
            const token = await issueIntegrationToken(body);
            return res.status(200).json({
                data: token,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

// Every endpoint below requires a valid integration access token.
router.use(authenticateIntegration);
router.use(clientRateLimit);

// ===================== Catalog =====================

router.get(
    "/products",
    requireScope("catalog:read"),
    validateIntegration({ query: productsQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = validatedQuery<ProductsQuery>(req);
            const result = await getProducts(query);
            return res.status(200).json({
                data: result.products,
                pagination: result.pagination,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

router.get(
    "/products/:id",
    requireScope("catalog:read"),
    validateIntegration({ params: productParamsSchema, query: emptyQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const params = validatedParams<ProductParams>(req);
            const product = await getProductById(params.id);
            return res.status(200).json({
                data: product,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

// ===================== Orders =====================

router.get(
    "/orders",
    requireScope("orders:read"),
    validateIntegration({ query: ordersQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = validatedQuery<OrdersQuery>(req);
            const result = await getOrders(query);
            return res.status(200).json({
                data: result.orders,
                pagination: result.pagination,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

// ===================== Analytics =====================

router.get(
    "/analytics/sales",
    requireScope("analytics:read"),
    validateIntegration({ query: analyticsSalesQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = validatedQuery<AnalyticsSalesQuery>(req);
            const analytics = await getSalesAnalytics(query);
            return res.status(200).json({
                data: analytics,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

router.get(
    "/analytics/low-stock",
    requireScope("inventory:read"),
    validateIntegration({ query: lowStockQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = validatedQuery<LowStockQuery>(req);
            const result = await getLowStockVariants(query);
            return res.status(200).json({
                data: result,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

// ===================== Reports =====================

router.get(
    "/reports/daily",
    requireScope("analytics:read"),
    validateIntegration({ query: dailyReportQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const query = validatedQuery<DailyReportQuery>(req);
            const report = await getDailyReport(query);
            return res.status(200).json({
                data: report,
                meta: requestMeta(req),
            });
        } catch (error) {
            return next(error);
        }
    }
);

// ===================== Health =====================

router.get(
    "/health",
    requireScope("health:read"),
    validateIntegration({ query: emptyQuerySchema }),
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const health = await getHealthStatus();
            return res
                .status(health.status === "ok" ? 200 : 503)
                .json({ data: health, meta: requestMeta(req) });
        } catch (error) {
            return next(error);
        }
    }
);

router.use(integrationNotFound);
router.use(integrationErrorHandler);

export default router;
