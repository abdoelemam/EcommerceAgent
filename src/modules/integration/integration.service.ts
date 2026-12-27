import mongoose from "mongoose";
import productModel from "../../model/product.model.js";
import orderModel, { OrderStatus, PaymentMethod } from "../../model/order.model.js";
import userModel, { Roletype } from "../../model/user.model.js";
import {
    DEFAULT_TIMEZONE,
    getZonedDayRange,
    parseFilterDate,
    validateDateRange,
} from "./integration.date.js";
import {
    integer,
    lowStockVariantDto,
    numeric,
    orderDto,
    productDto,
    roundMoney,
    toId,
    type LowStockRow,
} from "./integration.dto.js";
import { IntegrationError } from "./integration.errors.js";
import type {
    AnalyticsSalesQuery,
    DailyReportQuery,
    LowStockQuery,
    OrdersQuery,
    ProductsQuery,
} from "./integration.validation.js";

export interface PaginationMeta {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
}

function buildPagination(page: number, limit: number, total: number): PaginationMeta {
    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
    return {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
    };
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PRODUCT_LIST_SELECT =
    "name slug price discount finalPrice variants images categoryId brandId rateAvg rateCount createdAt updatedAt";
const PRODUCT_DETAIL_SELECT = `${PRODUCT_LIST_SELECT} description`;

export async function getProducts(params: ProductsQuery) {
    const filter: Record<string, unknown> = {};

    if (params.search) {
        filter.name = {
            $regex: escapeRegExp(params.search),
            $options: "i",
        };
    }
    if (params.categoryId) filter.categoryId = params.categoryId;
    if (params.brandId) filter.brandId = params.brandId;

    const and: Record<string, unknown>[] = [];
    if (params.inStock === true) {
        const stockCondition: Record<string, number> = { $gt: 0 };
        if (params.lowStockThreshold !== undefined) {
            stockCondition.$lte = params.lowStockThreshold;
        }
        and.push({ variants: { $elemMatch: { stock: stockCondition } } });
    } else if (params.inStock === false) {
        and.push({
            variants: { $not: { $elemMatch: { stock: { $gt: 0 } } } },
        });
        if (params.lowStockThreshold !== undefined) {
            and.push({
                variants: { $elemMatch: { stock: { $lte: params.lowStockThreshold } } },
            });
        }
    } else if (params.lowStockThreshold !== undefined) {
        and.push({
            variants: { $elemMatch: { stock: { $lte: params.lowStockThreshold } } },
        });
    }

    if (and.length > 0) filter.$and = and;

    const skip = (params.page - 1) * params.limit;

    const [documents, total] = await Promise.all([
        productModel
            .find(filter as never)
            .select(PRODUCT_LIST_SELECT)
            .populate("categoryId", "name slug")
            .populate("brandId", "name slug")
            .sort(params.sort)
            .skip(skip)
            .limit(params.limit)
            .lean(),
        productModel.countDocuments(filter as never),
    ]);

    return {
        products: documents.map((document) =>
            productDto(document as unknown as Record<string, unknown>)
        ),
        pagination: buildPagination(params.page, params.limit, total),
    };
}

export async function getProductById(id: string) {
    if (!mongoose.isValidObjectId(id)) {
        throw new IntegrationError(400, "INVALID_IDENTIFIER", "Invalid product id");
    }

    const document = await productModel
        .findById(id)
        .select(PRODUCT_DETAIL_SELECT)
        .populate("categoryId", "name slug")
        .populate("brandId", "name slug")
        .lean();

    if (!document) {
        throw new IntegrationError(404, "NOT_FOUND", "Product not found");
    }

    return productDto(document as unknown as Record<string, unknown>, { detail: true });
}

const ORDER_SELECT =
    "status paymentMethod isPaid paidAt totalPrice discount priceAfterDiscount items createdAt updatedAt";

function orderDateFilter(from?: string, to?: string): Record<string, Date> | undefined {
    if (!from && !to) return undefined;
    const createdAt: Record<string, Date> = {};
    if (from) {
        const parsedFrom = parseFilterDate(from, "start");
        if (!parsedFrom) {
            throw new IntegrationError(400, "VALIDATION_ERROR", "Invalid `from` date");
        }
        createdAt.$gte = parsedFrom;
    }
    if (to) {
        const parsedTo = parseFilterDate(to, "end");
        if (!parsedTo) {
            throw new IntegrationError(400, "VALIDATION_ERROR", "Invalid `to` date");
        }
        createdAt.$lte = parsedTo;
    }
    return createdAt;
}

export async function getOrders(params: OrdersQuery) {
    const filter: Record<string, unknown> = {};

    const createdAt = orderDateFilter(params.from, params.to);
    if (createdAt) {
        const fromDate = createdAt.$gte;
        const toDate = createdAt.$lte;
        if (fromDate && toDate) {
            const rangeError = validateDateRange(fromDate, toDate);
            if (rangeError) {
                throw new IntegrationError(400, "VALIDATION_ERROR", rangeError, [
                    { path: "from", message: rangeError },
                ]);
            }
        }
        filter.createdAt = createdAt;
    }

    if (params.status) filter.status = params.status;
    if (params.isPaid !== undefined) filter.isPaid = params.isPaid;

    const skip = (params.page - 1) * params.limit;

    const [documents, total] = await Promise.all([
        orderModel
            .find(filter as never)
            .select(ORDER_SELECT)
            .populate({ path: "items.productId", select: "name slug" })
            .sort("-createdAt")
            .skip(skip)
            .limit(params.limit)
            .lean(),
        orderModel.countDocuments(filter as never),
    ]);

    return {
        orders: documents.map((document) =>
            orderDto(document as unknown as Record<string, unknown>)
        ),
        pagination: buildPagination(params.page, params.limit, total),
    };
}

const ORDER_STATUS_VALUES: OrderStatus[] = [
    OrderStatus.pending,
    OrderStatus.processing,
    OrderStatus.shipped,
    OrderStatus.delivered,
    OrderStatus.cancelled,
];

const PAYMENT_METHOD_VALUES: PaymentMethod[] = [PaymentMethod.cash, PaymentMethod.card];

export const METRIC_DEFINITIONS = {
    currency: "EGP",
    revenue:
        "All revenue metrics exclude orders with status 'cancelled'. Paid revenue additionally requires isPaid = true.",
    netOrderAmount:
        "priceAfterDiscount when it is greater than 0; when priceAfterDiscount is 0/missing and discount is greater than 0, max(0, totalPrice - discount); otherwise totalPrice.",
    grossSales: "Sum of totalPrice for non-cancelled orders.",
    discounts:
        "Sum of max(0, totalPrice - netOrderAmount) for non-cancelled orders.",
    netSales: "Sum of netOrderAmount for non-cancelled orders.",
    paidRevenue:
        "Sum of netOrderAmount for non-cancelled orders where isPaid = true.",
    averageOrderValue: "netSales divided by nonCancelledOrderCount.",
    orderCount: "All orders in range, including cancelled orders.",
    paidOrderCount: "Paid, non-cancelled orders.",
} as const;

const GROUP_FORMATS: Record<"day" | "week" | "month", string> = {
    day: "%Y-%m-%d",
    week: "%G-W%V",
    month: "%Y-%m",
};

const NET_AMOUNT_EXPRESSION = {
    $cond: [
        { $gt: [{ $ifNull: ["$priceAfterDiscount", 0] }, 0] },
        { $ifNull: ["$priceAfterDiscount", 0] },
        {
            $cond: [
                { $gt: [{ $ifNull: ["$discount", 0] }, 0] },
                {
                    $max: [
                        0,
                        {
                            $subtract: [
                                { $ifNull: ["$totalPrice", 0] },
                                { $ifNull: ["$discount", 0] },
                            ],
                        },
                    ],
                },
                { $ifNull: ["$totalPrice", 0] },
            ],
        },
    ],
};

const IS_CANCELLED_EXPRESSION = {
    $eq: ["$status", OrderStatus.cancelled],
};

const DISCOUNT_AMOUNT_EXPRESSION = {
    $cond: [
        { $gt: [{ $ifNull: ["$totalPrice", 0] }, "$_netAmount"] },
        { $subtract: [{ $ifNull: ["$totalPrice", 0] }, "$_netAmount"] },
        0,
    ],
};

const PAID_REVENUE_EXPRESSION = {
    $cond: [
        {
            $and: [
                { $eq: ["$isPaid", true] },
                { $eq: ["$_isCancelled", false] },
            ],
        },
        "$_netAmount",
        0,
    ],
};

const PAID_ORDER_CONDITION = {
    $and: [{ $eq: ["$isPaid", true] }, { $eq: ["$_isCancelled", false] }],
};

function salesFacetsPipeline(
    match: Record<string, unknown>,
    groupBy: "day" | "week" | "month"
): unknown[] {
    const dateFormat = GROUP_FORMATS[groupBy];

    return [
        { $match: match },
        {
            $addFields: {
                _netAmount: NET_AMOUNT_EXPRESSION,
                _isCancelled: IS_CANCELLED_EXPRESSION,
            },
        },
        {
            $addFields: {
                _discountAmount: DISCOUNT_AMOUNT_EXPRESSION,
                _paidRevenue: PAID_REVENUE_EXPRESSION,
            },
        },
        {
            $facet: {
                summary: [
                    {
                        $group: {
                            _id: null,
                            orderCount: { $sum: 1 },
                            nonCancelledOrderCount: {
                                $sum: { $cond: ["$_isCancelled", 0, 1] },
                            },
                            cancelledOrderCount: {
                                $sum: { $cond: ["$_isCancelled", 1, 0] },
                            },
                            paidOrderCount: {
                                $sum: { $cond: [PAID_ORDER_CONDITION, 1, 0] },
                            },
                            grossSales: {
                                $sum: {
                                    $cond: ["$_isCancelled", 0, { $ifNull: ["$totalPrice", 0] }],
                                },
                            },
                            discounts: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_discountAmount"] },
                            },
                            netSales: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_netAmount"] },
                            },
                            paidRevenue: { $sum: "$_paidRevenue" },
                        },
                    },
                ],
                byStatus: [
                    {
                        $group: {
                            _id: "$status",
                            orderCount: { $sum: 1 },
                            paidOrderCount: {
                                $sum: { $cond: [PAID_ORDER_CONDITION, 1, 0] },
                            },
                            grossSales: {
                                $sum: {
                                    $cond: ["$_isCancelled", 0, { $ifNull: ["$totalPrice", 0] }],
                                },
                            },
                            discounts: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_discountAmount"] },
                            },
                            netSales: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_netAmount"] },
                            },
                            paidRevenue: { $sum: "$_paidRevenue" },
                        },
                    },
                    { $sort: { _id: 1 } },
                ],
                byPaymentMethod: [
                    {
                        $group: {
                            _id: "$paymentMethod",
                            orderCount: { $sum: 1 },
                            paidOrderCount: {
                                $sum: { $cond: [PAID_ORDER_CONDITION, 1, 0] },
                            },
                            grossSales: {
                                $sum: {
                                    $cond: ["$_isCancelled", 0, { $ifNull: ["$totalPrice", 0] }],
                                },
                            },
                            discounts: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_discountAmount"] },
                            },
                            netSales: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_netAmount"] },
                            },
                            paidRevenue: { $sum: "$_paidRevenue" },
                        },
                    },
                    { $sort: { _id: 1 } },
                ],
                series: [
                    {
                        $group: {
                            _id: {
                                $dateToString: {
                                    format: dateFormat,
                                    date: "$createdAt",
                                    timezone: "UTC",
                                },
                            },
                            orderCount: { $sum: 1 },
                            nonCancelledOrderCount: {
                                $sum: { $cond: ["$_isCancelled", 0, 1] },
                            },
                            cancelledOrderCount: {
                                $sum: { $cond: ["$_isCancelled", 1, 0] },
                            },
                            paidOrderCount: {
                                $sum: { $cond: [PAID_ORDER_CONDITION, 1, 0] },
                            },
                            grossSales: {
                                $sum: {
                                    $cond: ["$_isCancelled", 0, { $ifNull: ["$totalPrice", 0] }],
                                },
                            },
                            discounts: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_discountAmount"] },
                            },
                            netSales: {
                                $sum: { $cond: ["$_isCancelled", 0, "$_netAmount"] },
                            },
                            paidRevenue: { $sum: "$_paidRevenue" },
                        },
                    },
                    { $sort: { _id: 1 } },
                ],
            },
        },
    ];
}

interface SalesAggregationResult {
    summary: {
        orderCount: number;
        nonCancelledOrderCount: number;
        cancelledOrderCount: number;
        paidOrderCount: number;
        grossSales: number;
        discounts: number;
        netSales: number;
        paidRevenue: number;
        averageOrderValue: number;
        averagePaidOrderValue: number;
    };
    byStatus: Array<{
        status: OrderStatus;
        orderCount: number;
        paidOrderCount: number;
        grossSales: number;
        discounts: number;
        netSales: number;
        paidRevenue: number;
    }>;
    byPaymentMethod: Array<{
        paymentMethod: PaymentMethod;
        orderCount: number;
        paidOrderCount: number;
        grossSales: number;
        discounts: number;
        netSales: number;
        paidRevenue: number;
    }>;
    series: Array<{
        period: string;
        orderCount: number;
        nonCancelledOrderCount: number;
        cancelledOrderCount: number;
        paidOrderCount: number;
        grossSales: number;
        discounts: number;
        netSales: number;
        paidRevenue: number;
    }>;
}

function mapMoneyRow(row: Record<string, unknown>) {
    return {
        orderCount: integer(row.orderCount),
        paidOrderCount: integer(row.paidOrderCount),
        grossSales: roundMoney(numeric(row.grossSales)),
        discounts: roundMoney(numeric(row.discounts)),
        netSales: roundMoney(numeric(row.netSales)),
        paidRevenue: roundMoney(numeric(row.paidRevenue)),
    };
}

async function runSalesAggregation(
    match: Record<string, unknown>,
    groupBy: "day" | "week" | "month"
): Promise<SalesAggregationResult> {
    const results = await orderModel.aggregate(
        salesFacetsPipeline(match, groupBy) as never[]
    );
    const facet = (results[0] ?? {}) as Record<string, Array<Record<string, unknown>>>;

    const summaryRow = facet.summary?.[0] ?? {};
    const orderCount = integer(summaryRow.orderCount);
    const nonCancelledOrderCount = integer(summaryRow.nonCancelledOrderCount);
    const cancelledOrderCount = integer(summaryRow.cancelledOrderCount);
    const paidOrderCount = integer(summaryRow.paidOrderCount);
    const grossSales = roundMoney(numeric(summaryRow.grossSales));
    const discounts = roundMoney(numeric(summaryRow.discounts));
    const netSales = roundMoney(numeric(summaryRow.netSales));
    const paidRevenue = roundMoney(numeric(summaryRow.paidRevenue));

    const summary = {
        orderCount,
        nonCancelledOrderCount,
        cancelledOrderCount,
        paidOrderCount,
        grossSales,
        discounts,
        netSales,
        paidRevenue,
        averageOrderValue:
            nonCancelledOrderCount > 0
                ? roundMoney(netSales / nonCancelledOrderCount)
                : 0,
        averagePaidOrderValue:
            paidOrderCount > 0 ? roundMoney(paidRevenue / paidOrderCount) : 0,
    };

    const statusRows = new Map<string, Record<string, unknown>>();
    for (const row of facet.byStatus ?? []) {
        statusRows.set(String(row._id), row);
    }
    const byStatus = ORDER_STATUS_VALUES.map((status) => {
        const row = statusRows.get(status) ?? {};
        return { status, ...mapMoneyRow(row) };
    });

    const paymentRows = new Map<string, Record<string, unknown>>();
    for (const row of facet.byPaymentMethod ?? []) {
        paymentRows.set(String(row._id), row);
    }
    const byPaymentMethod = PAYMENT_METHOD_VALUES.map((paymentMethod) => {
        const row = paymentRows.get(paymentMethod) ?? {};
        return { paymentMethod, ...mapMoneyRow(row) };
    });

    const series = (facet.series ?? []).map((row) => ({
        period: String(row._id ?? ""),
        orderCount: integer(row.orderCount),
        nonCancelledOrderCount: integer(row.nonCancelledOrderCount),
        cancelledOrderCount: integer(row.cancelledOrderCount),
        paidOrderCount: integer(row.paidOrderCount),
        grossSales: roundMoney(numeric(row.grossSales)),
        discounts: roundMoney(numeric(row.discounts)),
        netSales: roundMoney(numeric(row.netSales)),
        paidRevenue: roundMoney(numeric(row.paidRevenue)),
    }));

    return { summary, byStatus, byPaymentMethod, series };
}

export async function getSalesAnalytics(params: AnalyticsSalesQuery) {
    const now = new Date();
    const to = params.to
        ? parseFilterDate(params.to, "end")
        : now;
    const from = params.from
        ? parseFilterDate(params.from, "start")
        : new Date((to ?? now).getTime() - 30 * 86_400_000);

    if (!from || !to) {
        throw new IntegrationError(400, "VALIDATION_ERROR", "Invalid date range");
    }

    const rangeError = validateDateRange(from, to);
    if (rangeError) {
        throw new IntegrationError(400, "VALIDATION_ERROR", rangeError, [
            { path: "from", message: rangeError },
        ]);
    }

    const aggregated = await runSalesAggregation(
        { createdAt: { $gte: from, $lte: to } },
        params.groupBy
    );

    return {
        range: {
            from: from.toISOString(),
            to: to.toISOString(),
            groupBy: params.groupBy,
            seriesTimezone: "UTC",
        },
        summary: aggregated.summary,
        byStatus: aggregated.byStatus,
        byPaymentMethod: aggregated.byPaymentMethod,
        series: aggregated.series,
        metricDefinitions: METRIC_DEFINITIONS,
    };
}

export async function getLowStockVariants(params: LowStockQuery) {
    const results = await productModel.aggregate([
        { $unwind: { path: "$variants", preserveNullAndEmptyArrays: false } },
        { $match: { "variants.stock": { $lte: params.threshold } } },
        { $sort: { "variants.stock": 1, name: 1, "variants._id": 1 } },
        {
            $facet: {
                items: [
                    { $limit: params.limit },
                    {
                        $project: {
                            _id: 0,
                            productId: "$_id",
                            productName: "$name",
                            variantId: "$variants._id",
                            color: "$variants.color",
                            size: "$variants.size",
                            stock: "$variants.stock",
                            price: "$price",
                            finalPrice: "$finalPrice",
                        },
                    },
                ],
                total: [{ $count: "count" }],
            },
        },
    ]);

    const facet = (results[0] ?? {}) as {
        items?: LowStockRow[];
        total?: Array<{ count?: number }>;
    };

    return {
        items: (facet.items ?? []).map(lowStockVariantDto),
        totalMatched: integer(facet.total?.[0]?.count),
        threshold: params.threshold,
        limit: params.limit,
    };
}

async function getTopSellingProducts(
    start: Date,
    end: Date,
    limit: number
) {
    const rows = await orderModel.aggregate([
        {
            $match: {
                createdAt: { $gte: start, $lt: end },
                status: { $ne: OrderStatus.cancelled },
            },
        },
        { $unwind: "$items" },
        {
            $group: {
                _id: "$items.productId",
                quantitySold: { $sum: { $ifNull: ["$items.quantity", 0] } },
                itemRevenue: {
                    $sum: {
                        $multiply: [
                            { $ifNull: ["$items.finalPrice", 0] },
                            { $ifNull: ["$items.quantity", 0] },
                        ],
                    },
                },
            },
        },
        { $sort: { quantitySold: -1, itemRevenue: -1, _id: 1 } },
        { $limit: limit },
        {
            $lookup: {
                from: "products",
                localField: "_id",
                foreignField: "_id",
                as: "product",
            },
        },
        { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },
        {
            $project: {
                _id: 0,
                productId: "$_id",
                name: { $ifNull: ["$product.name", null] },
                slug: { $ifNull: ["$product.slug", null] },
                quantitySold: 1,
                itemRevenue: 1,
            },
        },
    ]);

    return rows.map((row) => ({
        productId: toId(row.productId),
        name: typeof row.name === "string" ? row.name : null,
        slug: typeof row.slug === "string" ? row.slug : null,
        quantitySold: integer(row.quantitySold),
        itemRevenue: roundMoney(numeric(row.itemRevenue)),
        itemRevenueDefinition:
            "Sum of order item finalPrice multiplied by quantity for non-cancelled orders.",
    }));
}

export async function getDailyReport(params: DailyReportQuery) {
    const timezone = params.timezone || DEFAULT_TIMEZONE;
    const { start, end } = getZonedDayRange(params.date, timezone);

    const [aggregated, lowStock, newCustomers, topSellingProducts] = await Promise.all([
        runSalesAggregation(
            { createdAt: { $gte: start, $lt: end } },
            "day"
        ),
        getLowStockVariants({
            threshold: params.lowStockThreshold,
            limit: 20,
        }),
        userModel.countDocuments({
            role: Roletype.user,
            isDeleted: { $ne: true },
            createdAt: { $gte: start, $lt: end },
        }),
        getTopSellingProducts(start, end, 10),
    ]);

    return {
        date: params.date,
        timezone,
        range: {
            startUtc: start.toISOString(),
            endUtc: end.toISOString(),
            endExclusive: true,
        },
        sales: aggregated.summary,
        ordersByStatus: aggregated.byStatus,
        paymentBreakdown: aggregated.byPaymentMethod,
        topSellingProducts,
        lowStockProducts: lowStock.items,
        lowStockThreshold: params.lowStockThreshold,
        newCustomers,
        revenueDefinition: METRIC_DEFINITIONS,
    };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                    () => reject(new Error("Database health check timed out")),
                    timeoutMs
                );
                timer.unref();
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export async function getHealthStatus() {
    const startedAt = Date.now();
    let connected = false;

    try {
        const db = mongoose.connection.db;
        if (db) {
            await withTimeout(db.admin().command({ ping: 1 }), 3_000);
            connected = true;
        }
    } catch {
        connected = false;
    }

    return {
        status: connected ? ("ok" as const) : ("unavailable" as const),
        database: connected ? ("connected" as const) : ("disconnected" as const),
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        version: "v1",
    };
}
