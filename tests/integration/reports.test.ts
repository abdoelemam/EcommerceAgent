import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import productModel from "../../src/model/product.model.js";
import orderModel, {
    OrderStatus,
    PaymentMethod,
} from "../../src/model/order.model.js";
import userModel from "../../src/model/user.model.js";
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
let p1Id: string;
let p2Id: string;
let p3Id: string;
let p1VariantLowId: string;
let p1VariantHighId: string;
let p2VariantId: string;
let p3VariantId: string;

async function setOrderDate(orderId: string, date: string) {
    await orderModel.collection.updateOne(
        { _id: new Types.ObjectId(orderId) },
        { $set: { createdAt: new Date(date), updatedAt: new Date(date) } }
    );
}

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
    await connectTestDatabase("reports");
    token = await getAccessToken(server.baseUrl);

    const creatorId = new Types.ObjectId();
    const categoryId = new Types.ObjectId();

    const p1 = await productModel.create({
        name: "Product Alpha",
        slug: "product-alpha",
        description: "First product used in daily report tests.",
        price: 100,
        discount: 0,
        categoryId,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/a.jpg", key: "a-key" }],
        variants: [
            { color: "Red", size: "S", stock: 1, priceDiff: 0 },
            { color: "Blue", size: "M", stock: 20, priceDiff: 0 },
        ],
    });
    const p2 = await productModel.create({
        name: "Product Beta",
        slug: "product-beta",
        description: "Second product used in daily report tests.",
        price: 50,
        discount: 0,
        categoryId,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/b.jpg", key: "b-key" }],
        variants: [{ color: "Green", size: "L", stock: 8, priceDiff: 0 }],
    });
    const p3 = await productModel.create({
        name: "Product Gamma",
        slug: "product-gamma",
        description: "Third product used in daily report tests.",
        price: 201,
        discount: 0,
        categoryId,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/c.jpg", key: "c-key" }],
        variants: [{ color: "Black", size: "XL", stock: 3, priceDiff: 0 }],
    });

    p1Id = p1._id.toString();
    p2Id = p2._id.toString();
    p3Id = p3._id.toString();
    p1VariantLowId = p1.variants[0]!._id!.toString();
    p1VariantHighId = p1.variants[1]!._id!.toString();
    p2VariantId = p2.variants[0]!._id!.toString();
    p3VariantId = p3.variants[0]!._id!.toString();

    const makeOrder = async (data: {
        items: Array<{
            productId: string;
            variantId: string;
            quantity: number;
            price: number;
            finalPrice: number;
        }>;
        totalPrice: number;
        discount: number;
        priceAfterDiscount: number;
        status: OrderStatus;
        isPaid: boolean;
        paymentMethod: PaymentMethod;
        createdAt: string;
    }) => {
        const order = await orderModel.create({
            userId: new Types.ObjectId(),
            items: data.items,
            totalPrice: data.totalPrice,
            discount: data.discount,
            priceAfterDiscount: data.priceAfterDiscount,
            shippingAddress: {
                street: "77 Private Road",
                city: "Cairo",
                phone: "01055555555",
            },
            paymentMethod: data.paymentMethod,
            status: data.status,
            isPaid: data.isPaid,
            ...(data.isPaid ? { paidAt: new Date(data.createdAt) } : {}),
        });
        await setOrderDate(order._id.toString(), data.createdAt);
        return order._id.toString();
    };

    // Jan 2 00:30 Africa/Cairo (UTC+2) => Jan 1 22:30Z. Delivered, paid, net 90.
    await makeOrder({
        items: [
            {
                productId: p1Id,
                variantId: p1VariantLowId,
                quantity: 2,
                price: 50,
                finalPrice: 45,
            },
        ],
        totalPrice: 100,
        discount: 10,
        priceAfterDiscount: 90,
        status: OrderStatus.delivered,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        createdAt: "2026-01-01T22:30:00.000Z",
    });

    // Jan 1 23:30 Africa/Cairo => Jan 1 21:30Z. Must be excluded from Jan 2 Cairo.
    await makeOrder({
        items: [
            {
                productId: p2Id,
                variantId: p2VariantId,
                quantity: 100,
                price: 50,
                finalPrice: 50,
            },
        ],
        totalPrice: 5000,
        discount: 0,
        priceAfterDiscount: 5000,
        status: OrderStatus.delivered,
        isPaid: true,
        paymentMethod: PaymentMethod.cash,
        createdAt: "2026-01-01T21:30:00.000Z",
    });

    // Jan 2 23:30 Africa/Cairo => Jan 2 21:30Z. Pending, unpaid, net 30.
    await makeOrder({
        items: [
            {
                productId: p2Id,
                variantId: p2VariantId,
                quantity: 1,
                price: 30,
                finalPrice: 30,
            },
        ],
        totalPrice: 30,
        discount: 0,
        priceAfterDiscount: 0,
        status: OrderStatus.pending,
        isPaid: false,
        paymentMethod: PaymentMethod.cash,
        createdAt: "2026-01-02T21:30:00.000Z",
    });

    // Jan 2 12:00 Africa/Cairo => Jan 2 10:00Z. Cancelled, marked paid: excluded from revenue.
    await makeOrder({
        items: [
            {
                productId: p3Id,
                variantId: p3VariantId,
                quantity: 50,
                price: 10,
                finalPrice: 10,
            },
        ],
        totalPrice: 500,
        discount: 0,
        priceAfterDiscount: 500,
        status: OrderStatus.cancelled,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        createdAt: "2026-01-02T10:00:00.000Z",
    });

    // Jan 3 00:30 Africa/Cairo => Jan 2 22:30Z. Outside Jan 2 Cairo, inside Jan 2 UTC.
    await makeOrder({
        items: [
            {
                productId: p1Id,
                variantId: p1VariantHighId,
                quantity: 100,
                price: 10,
                finalPrice: 10,
            },
        ],
        totalPrice: 999,
        discount: 0,
        priceAfterDiscount: 999,
        status: OrderStatus.cancelled,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        createdAt: "2026-01-02T22:30:00.000Z",
    });

    // New customer counting: only active users with role=user inside the range.
    await userModel.collection.insertMany([
        {
            fname: "Inside",
            lname: "One",
            email: "customer-one@example.com",
            password: "hashed-password-1",
            phone: "01011111111",
            gender: "female",
            role: "user",
            isVerified: true,
            isBlocked: false,
            isDeleted: false,
            createdAt: new Date("2026-01-02T00:00:00.000Z"),
            updatedAt: new Date("2026-01-02T00:00:00.000Z"),
        },
        {
            fname: "Inside",
            lname: "Two",
            email: "customer-two@example.com",
            password: "hashed-password-2",
            phone: "01022222222",
            gender: "male",
            role: "user",
            isVerified: true,
            isBlocked: false,
            isDeleted: false,
            createdAt: new Date("2026-01-02T21:59:59.000Z"),
            updatedAt: new Date("2026-01-02T21:59:59.000Z"),
        },
        {
            fname: "Outside",
            lname: "Before",
            email: "outside-before@example.com",
            password: "hashed-password-3",
            phone: "01033333333",
            gender: "male",
            role: "user",
            isVerified: true,
            isBlocked: false,
            isDeleted: false,
            createdAt: new Date("2026-01-01T21:59:59.000Z"),
            updatedAt: new Date("2026-01-01T21:59:59.000Z"),
        },
        {
            fname: "Admin",
            lname: "Inside",
            email: "admin-inside@example.com",
            password: "hashed-password-4",
            phone: "01044444444",
            gender: "male",
            role: "admin",
            isVerified: true,
            isBlocked: false,
            isDeleted: false,
            createdAt: new Date("2026-01-02T10:00:00.000Z"),
            updatedAt: new Date("2026-01-02T10:00:00.000Z"),
        },
        {
            fname: "Deleted",
            lname: "Inside",
            email: "deleted-inside@example.com",
            password: "hashed-password-5",
            phone: "01066666666",
            gender: "female",
            role: "user",
            isVerified: true,
            isBlocked: false,
            isDeleted: true,
            createdAt: new Date("2026-01-02T10:00:00.000Z"),
            updatedAt: new Date("2026-01-02T10:00:00.000Z"),
        },
    ]);
});

after(async () => {
    await server.close();
    await disconnectTestDatabase();
});

test("GET /reports/daily defaults to Africa/Cairo and respects local-day boundaries", async () => {
    const response = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02",
        { token }
    );
    assert.equal(response.status, 200);
    const data = response.body.data;

    assert.equal(data.date, "2026-01-02");
    assert.equal(data.timezone, "Africa/Cairo");
    assert.deepEqual(data.range, {
        startUtc: "2026-01-01T22:00:00.000Z",
        endUtc: "2026-01-02T22:00:00.000Z",
        endExclusive: true,
    });

    assert.deepEqual(data.sales, {
        orderCount: 3,
        nonCancelledOrderCount: 2,
        cancelledOrderCount: 1,
        paidOrderCount: 1,
        grossSales: 130,
        discounts: 10,
        netSales: 120,
        paidRevenue: 90,
        averageOrderValue: 60,
        averagePaidOrderValue: 90,
    });

    const statusMap = new Map(
        data.ordersByStatus.map((row: any) => [row.status, row])
    );
    assert.equal(statusMap.get("delivered").orderCount, 1);
    assert.equal(statusMap.get("delivered").netSales, 90);
    assert.equal(statusMap.get("pending").orderCount, 1);
    assert.equal(statusMap.get("pending").netSales, 30);
    assert.equal(statusMap.get("cancelled").orderCount, 1);
    assert.equal(statusMap.get("cancelled").netSales, 0);

    assert.equal(data.topSellingProducts.length, 2);
    assert.equal(data.topSellingProducts[0].productId, p1Id);
    assert.equal(data.topSellingProducts[0].name, "Product Alpha");
    assert.equal(data.topSellingProducts[0].quantitySold, 2);
    assert.equal(data.topSellingProducts[0].itemRevenue, 90);
    assert.equal(data.topSellingProducts[1].productId, p2Id);
    assert.equal(data.topSellingProducts[1].quantitySold, 1);
    assert.equal(data.topSellingProducts[1].itemRevenue, 30);

    assert.equal(data.lowStockThreshold, 5);
    assert.deepEqual(
        data.lowStockProducts.map((item: any) => ({
            productId: item.productId,
            stock: item.stock,
        })),
        [
            { productId: p1Id, stock: 1 },
            { productId: p3Id, stock: 3 },
        ]
    );

    assert.equal(data.newCustomers, 2);
    assert.ok(data.revenueDefinition.netOrderAmount.includes("priceAfterDiscount"));
    assert.ok(data.revenueDefinition.paidRevenue.includes("isPaid"));
});

test("GET /reports/daily uses the requested timezone for boundaries", async () => {
    const response = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02&timezone=UTC",
        { token }
    );
    assert.equal(response.status, 200);
    const data = response.body.data;

    assert.equal(data.timezone, "UTC");
    assert.deepEqual(data.range, {
        startUtc: "2026-01-02T00:00:00.000Z",
        endUtc: "2026-01-03T00:00:00.000Z",
        endExclusive: true,
    });

    assert.equal(data.sales.orderCount, 3);
    assert.equal(data.sales.cancelledOrderCount, 2);
    assert.equal(data.sales.nonCancelledOrderCount, 1);
    assert.equal(data.sales.paidOrderCount, 0);
    assert.equal(data.sales.grossSales, 30);
    assert.equal(data.sales.netSales, 30);
    assert.equal(data.sales.paidRevenue, 0);
    assert.equal(data.topSellingProducts.length, 1);
    assert.equal(data.topSellingProducts[0].productId, p2Id);
    assert.equal(data.topSellingProducts[0].quantitySold, 1);
});

test("GET /reports/daily validates date, timezone, threshold and unknown fields", async () => {
    const missingDate = await apiRequest(server.baseUrl, "/reports/daily", { token });
    assert.equal(missingDate.status, 400);

    const badDate = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-02-30",
        { token }
    );
    assert.equal(badDate.status, 400);

    const badFormat = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=02-01-2026",
        { token }
    );
    assert.equal(badFormat.status, 400);

    const badTimezone = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02&timezone=Not/A_Zone",
        { token }
    );
    assert.equal(badTimezone.status, 400);

    const badThreshold = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02&lowStockThreshold=-1",
        { token }
    );
    assert.equal(badThreshold.status, 400);

    const unknown = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02&includeCustomers=true",
        { token }
    );
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.code, "VALIDATION_ERROR");

    const thresholdZero = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02&lowStockThreshold=0",
        { token }
    );
    assert.equal(thresholdZero.status, 200);
    assert.equal(thresholdZero.body.data.lowStockProducts.length, 0);
});

test("GET /reports/daily never includes customer PII", async () => {
    const response = await apiRequest(
        server.baseUrl,
        "/reports/daily?date=2026-01-02",
        { token }
    );
    assert.equal(response.status, 200);
    assertNoKeys(response.body, [
        "shippingAddress",
        "phone",
        "email",
        "userId",
        "customer",
        "customerEmail",
        "password",
        "createdBy",
    ]);
    for (const secret of [
        "customer-one@example.com",
        "01011111111",
        "hashed-password-1",
        "77 Private Road",
        "01055555555",
    ]) {
        assert.equal(response.text.includes(secret), false);
    }
});
