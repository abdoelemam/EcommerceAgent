import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import orderModel, {
    OrderStatus,
    PaymentMethod,
} from "../../src/model/order.model.js";
import {
    apiRequest,
    assertNoKeys,
    connectTestDatabase,
    disconnectTestDatabase,
    getAccessToken,
    setIntegrationEnv,
    startTestServer,
    type TestServer,
} from "./helpers.js";

let server: TestServer;
let token: string;
let orderA: string;
let orderB: string;
let orderC: string;
let orderOutside: string;

async function setOrderDate(orderId: string, date: string) {
    await orderModel.collection.updateOne(
        { _id: new Types.ObjectId(orderId) },
        { $set: { createdAt: new Date(date), updatedAt: new Date(date) } }
    );
}

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
    await connectTestDatabase("analytics");
    token = await getAccessToken(server.baseUrl);

    const userId = new Types.ObjectId();
    const productId = new Types.ObjectId();
    const variantId = new Types.ObjectId();

    const makeOrder = async (data: {
        status: OrderStatus;
        isPaid: boolean;
        paymentMethod: PaymentMethod;
        totalPrice: number;
        discount: number;
        priceAfterDiscount: number;
        createdAt: string;
    }) => {
        const order = await orderModel.create({
            userId,
            items: [
                {
                    productId,
                    variantId,
                    quantity: 1,
                    price: data.totalPrice,
                    finalPrice: data.totalPrice,
                },
            ],
            totalPrice: data.totalPrice,
            discount: data.discount,
            priceAfterDiscount: data.priceAfterDiscount,
            shippingAddress: {
                street: "10 Analytics Street",
                city: "Cairo",
                phone: "01098765432",
            },
            paymentMethod: data.paymentMethod,
            status: data.status,
            isPaid: data.isPaid,
            ...(data.isPaid ? { paidAt: new Date(data.createdAt) } : {}),
        });
        await setOrderDate(order._id.toString(), data.createdAt);
        return order._id.toString();
    };

    // Non-cancelled, paid, discounted: net = 80
    orderA = await makeOrder({
        status: OrderStatus.delivered,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        totalPrice: 100,
        discount: 20,
        priceAfterDiscount: 80,
        createdAt: "2026-01-05T10:00:00.000Z",
    });
    // Non-cancelled, unpaid, no coupon: priceAfterDiscount is 0, so net = totalPrice = 200
    orderB = await makeOrder({
        status: OrderStatus.pending,
        isPaid: false,
        paymentMethod: PaymentMethod.cash,
        totalPrice: 200,
        discount: 0,
        priceAfterDiscount: 0,
        createdAt: "2026-01-06T10:00:00.000Z",
    });
    // Cancelled but marked paid: must be excluded from all revenue
    orderC = await makeOrder({
        status: OrderStatus.cancelled,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        totalPrice: 300,
        discount: 0,
        priceAfterDiscount: 300,
        createdAt: "2026-01-07T10:00:00.000Z",
    });
    // Outside requested range
    orderOutside = await makeOrder({
        status: OrderStatus.delivered,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        totalPrice: 999,
        discount: 0,
        priceAfterDiscount: 999,
        createdAt: "2025-12-31T23:59:59.000Z",
    });
});

after(async () => {
    await server.close();
    await disconnectTestDatabase();
});

test("GET /analytics/sales computes revenue with cancelled and unpaid rules", async () => {
    const response = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2026-01-01&to=2026-01-31&groupBy=day",
        { token }
    );
    assert.equal(response.status, 200);

    const data = response.body.data;
    assert.deepEqual(data.range, {
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-01-31T23:59:59.999Z",
        groupBy: "day",
        seriesTimezone: "UTC",
    });

    assert.deepEqual(data.summary, {
        orderCount: 3,
        nonCancelledOrderCount: 2,
        cancelledOrderCount: 1,
        paidOrderCount: 1,
        grossSales: 300,
        discounts: 20,
        netSales: 280,
        paidRevenue: 80,
        averageOrderValue: 140,
        averagePaidOrderValue: 80,
    });

    const byStatus = new Map(
        data.byStatus.map((row: any) => [row.status, row])
    );
    assert.deepEqual(byStatus.get("delivered"), {
        status: "delivered",
        orderCount: 1,
        paidOrderCount: 1,
        grossSales: 100,
        discounts: 20,
        netSales: 80,
        paidRevenue: 80,
    });
    assert.deepEqual(byStatus.get("pending"), {
        status: "pending",
        orderCount: 1,
        paidOrderCount: 0,
        grossSales: 200,
        discounts: 0,
        netSales: 200,
        paidRevenue: 0,
    });
    assert.deepEqual(byStatus.get("cancelled"), {
        status: "cancelled",
        orderCount: 1,
        paidOrderCount: 0,
        grossSales: 0,
        discounts: 0,
        netSales: 0,
        paidRevenue: 0,
    });

    const byPayment = new Map(
        data.byPaymentMethod.map((row: any) => [row.paymentMethod, row])
    );
    assert.deepEqual(byPayment.get("card"), {
        paymentMethod: "card",
        orderCount: 2,
        paidOrderCount: 1,
        grossSales: 100,
        discounts: 20,
        netSales: 80,
        paidRevenue: 80,
    });
    assert.deepEqual(byPayment.get("cash"), {
        paymentMethod: "cash",
        orderCount: 1,
        paidOrderCount: 0,
        grossSales: 200,
        discounts: 0,
        netSales: 200,
        paidRevenue: 0,
    });

    assert.deepEqual(
        data.series.map((row: any) => ({
            period: row.period,
            orderCount: row.orderCount,
            nonCancelledOrderCount: row.nonCancelledOrderCount,
            cancelledOrderCount: row.cancelledOrderCount,
            paidOrderCount: row.paidOrderCount,
            netSales: row.netSales,
            paidRevenue: row.paidRevenue,
        })),
        [
            {
                period: "2026-01-05",
                orderCount: 1,
                nonCancelledOrderCount: 1,
                cancelledOrderCount: 0,
                paidOrderCount: 1,
                netSales: 80,
                paidRevenue: 80,
            },
            {
                period: "2026-01-06",
                orderCount: 1,
                nonCancelledOrderCount: 1,
                cancelledOrderCount: 0,
                paidOrderCount: 0,
                netSales: 200,
                paidRevenue: 0,
            },
            {
                period: "2026-01-07",
                orderCount: 1,
                nonCancelledOrderCount: 0,
                cancelledOrderCount: 1,
                paidOrderCount: 0,
                netSales: 0,
                paidRevenue: 0,
            },
        ]
    );

    // Orders outside the requested range must not affect the totals.
    assert.equal(response.text.includes(orderOutside), false);
    assert.equal(data.summary.grossSales, 300);

    assert.ok(data.metricDefinitions.revenue.includes("cancelled"));
    assertNoKeys(response.body, [
        "shippingAddress",
        "phone",
        "email",
        "userId",
        "customer",
    ]);
    assert.equal(response.text.includes("01098765432"), false);
    assert.equal(response.text.includes("10 Analytics Street"), false);
});

test("GET /analytics/sales supports week and month groupings", async () => {
    const weekly = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2026-01-01&to=2026-01-31&groupBy=week",
        { token }
    );
    assert.equal(weekly.status, 200);
    assert.equal(weekly.body.data.series.length, 1);
    assert.equal(weekly.body.data.series[0].period, "2026-W02");
    assert.equal(weekly.body.data.series[0].orderCount, 3);
    assert.equal(weekly.body.data.series[0].netSales, 280);

    const monthly = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2026-01-01&to=2026-01-31&groupBy=month",
        { token }
    );
    assert.equal(monthly.status, 200);
    assert.equal(monthly.body.data.series.length, 1);
    assert.equal(monthly.body.data.series[0].period, "2026-01");
    assert.equal(monthly.body.data.summary.paidRevenue, 80);
});

test("full-discount orders with priceAfterDiscount=0 are not counted as revenue", async () => {
    const order = await orderModel.create({
        userId: new Types.ObjectId(),
        items: [
            {
                productId: new Types.ObjectId(),
                variantId: new Types.ObjectId(),
                quantity: 1,
                price: 100,
                finalPrice: 100,
            },
        ],
        totalPrice: 100,
        discount: 100,
        priceAfterDiscount: 0,
        shippingAddress: {
            street: "10 Full Discount Street",
            city: "Cairo",
            phone: "01099999999",
        },
        paymentMethod: PaymentMethod.card,
        status: OrderStatus.delivered,
        isPaid: true,
        paidAt: new Date("2026-02-10T10:00:00.000Z"),
    });
    await setOrderDate(order._id.toString(), "2026-02-10T10:00:00.000Z");

    const analytics = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2026-02-01&to=2026-02-28&groupBy=day",
        { token }
    );
    assert.equal(analytics.status, 200);
    assert.deepEqual(analytics.body.data.summary, {
        orderCount: 1,
        nonCancelledOrderCount: 1,
        cancelledOrderCount: 0,
        paidOrderCount: 1,
        grossSales: 100,
        discounts: 100,
        netSales: 0,
        paidRevenue: 0,
        averageOrderValue: 0,
        averagePaidOrderValue: 0,
    });

    const orders = await apiRequest(
        server.baseUrl,
        "/orders?from=2026-02-01&to=2026-02-28",
        { token }
    );
    assert.equal(orders.status, 200);
    assert.equal(orders.body.data.length, 1);
    assert.equal(orders.body.data[0].totalPrice, 100);
    assert.equal(orders.body.data[0].discount, 100);
    assert.equal(orders.body.data[0].netAmount, 0);
});

test("GET /analytics/sales validates dates, groupBy and unknown fields", async () => {
    const badGroup = await apiRequest(
        server.baseUrl,
        "/analytics/sales?groupBy=year",
        { token }
    );
    assert.equal(badGroup.status, 400);

    const reversed = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2026-02-01&to=2026-01-01",
        { token }
    );
    assert.equal(reversed.status, 400);

    const tooWide = await apiRequest(
        server.baseUrl,
        "/analytics/sales?from=2024-01-01&to=2026-12-31",
        { token }
    );
    assert.equal(tooWide.status, 400);

    const unknown = await apiRequest(
        server.baseUrl,
        "/analytics/sales?collection=users",
        { token }
    );
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.code, "VALIDATION_ERROR");

    const defaults = await apiRequest(server.baseUrl, "/analytics/sales", { token });
    assert.equal(defaults.status, 200);
    assert.equal(defaults.body.data.range.groupBy, "day");
    assert.equal(defaults.body.data.summary.orderCount, 0);
    assert.equal(defaults.body.data.summary.netSales, 0);
});
