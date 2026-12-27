import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import productModel from "../../src/model/product.model.js";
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
let productId: string;
let variantId: string;
let orderA: string;
let orderB: string;
let orderC: string;
let orderD: string;
const customerUserId = new Types.ObjectId();

async function setOrderDate(orderId: string, date: string) {
    await orderModel.collection.updateOne(
        { _id: new Types.ObjectId(orderId) },
        { $set: { createdAt: new Date(date), updatedAt: new Date(date) } }
    );
}

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
    await connectTestDatabase("orders");
    token = await getAccessToken(server.baseUrl);

    const creatorId = new Types.ObjectId();
    const categoryId = new Types.ObjectId();
    const product = await productModel.create({
        name: "Order Test Product",
        slug: "order-test-product",
        description: "A product used for order endpoint tests.",
        price: 100,
        discount: 0,
        categoryId,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/p.jpg", key: "p-key" }],
        variants: [{ color: "Black", size: "M", stock: 50, priceDiff: 0 }],
    });
    productId = product._id.toString();
    variantId = product.variants[0]!._id!.toString();

    const makeOrder = async (
        data: {
            status: OrderStatus;
            isPaid: boolean;
            paymentMethod: PaymentMethod;
            totalPrice: number;
            discount: number;
            priceAfterDiscount: number;
            createdAt: string;
        }
    ) => {
        const order = await orderModel.create({
            userId: customerUserId,
            items: [
                {
                    productId,
                    variantId,
                    quantity: 2,
                    price: 100,
                    finalPrice: 90,
                },
            ],
            totalPrice: data.totalPrice,
            discount: data.discount,
            priceAfterDiscount: data.priceAfterDiscount,
            shippingAddress: {
                street: "123 Secret Street",
                city: "Cairo",
                phone: "01012345678",
            },
            paymentMethod: data.paymentMethod,
            status: data.status,
            isPaid: data.isPaid,
            ...(data.isPaid ? { paidAt: new Date(data.createdAt) } : {}),
        });
        await setOrderDate(order._id.toString(), data.createdAt);
        return order._id.toString();
    };

    orderA = await makeOrder({
        status: OrderStatus.delivered,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        totalPrice: 100,
        discount: 20,
        priceAfterDiscount: 80,
        createdAt: "2026-01-05T23:30:00.000Z",
    });
    orderB = await makeOrder({
        status: OrderStatus.pending,
        isPaid: false,
        paymentMethod: PaymentMethod.cash,
        totalPrice: 200,
        discount: 0,
        priceAfterDiscount: 0,
        createdAt: "2026-01-06T10:00:00.000Z",
    });
    orderC = await makeOrder({
        status: OrderStatus.cancelled,
        isPaid: true,
        paymentMethod: PaymentMethod.card,
        totalPrice: 300,
        discount: 0,
        priceAfterDiscount: 300,
        createdAt: "2026-01-10T10:00:00.000Z",
    });
    orderD = await makeOrder({
        status: OrderStatus.shipped,
        isPaid: true,
        paymentMethod: PaymentMethod.cash,
        totalPrice: 150,
        discount: 30,
        priceAfterDiscount: 120,
        createdAt: "2026-01-20T10:00:00.000Z",
    });
});

after(async () => {
    await server.close();
    await disconnectTestDatabase();
});

test("GET /orders returns sanitized paginated orders without customer PII", async () => {
    const response = await apiRequest(server.baseUrl, "/orders?page=1&limit=2", { token });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.length, 2);
    assert.deepEqual(response.body.pagination, {
        page: 1,
        limit: 2,
        total: 4,
        totalPages: 2,
        hasNextPage: true,
        hasPrevPage: false,
    });

    const order = response.body.data[0];
    assert.equal(order.status, "shipped");
    assert.equal(order.paymentMethod, "cash");
    assert.equal(order.isPaid, true);
    assert.equal(order.totalPrice, 150);
    assert.equal(order.discount, 30);
    assert.equal(order.netAmount, 120);
    assert.equal(order.items[0].productName, "Order Test Product");
    assert.equal(order.items[0].quantity, 2);
    assert.equal(order.items[0].lineTotal, 180);

    assertNoKeys(response.body, [
        "shippingAddress",
        "street",
        "city",
        "phone",
        "email",
        "userId",
        "customer",
        "couponId",
    ]);
    assert.equal(response.text.includes("123 Secret Street"), false);
    assert.equal(response.text.includes("01012345678"), false);
    assert.equal(response.text.includes(customerUserId.toString()), false);

    const pageTwo = await apiRequest(server.baseUrl, "/orders?page=2&limit=2", { token });
    assert.equal(pageTwo.status, 200);
    assert.equal(pageTwo.body.data.length, 2);
    assert.equal(pageTwo.body.pagination.hasPrevPage, true);
    assert.equal(pageTwo.body.pagination.hasNextPage, false);
});

test("GET /orders filters by from/to dates as inclusive UTC boundaries", async () => {
    const range = await apiRequest(
        server.baseUrl,
        "/orders?from=2026-01-06&to=2026-01-10",
        { token }
    );
    assert.equal(range.status, 200);
    assert.deepEqual(
        range.body.data.map((order: any) => order.id).sort(),
        [orderB, orderC].sort()
    );

    const singleDay = await apiRequest(
        server.baseUrl,
        "/orders?from=2026-01-05&to=2026-01-05",
        { token }
    );
    assert.equal(singleDay.status, 200);
    assert.deepEqual(
        singleDay.body.data.map((order: any) => order.id),
        [orderA]
    );

    const exclusive = await apiRequest(
        server.baseUrl,
        "/orders?from=2026-01-07T00:00:00.000Z&to=2026-01-31T00:00:00.000Z",
        { token }
    );
    assert.equal(exclusive.status, 200);
    assert.deepEqual(
        exclusive.body.data.map((order: any) => order.id).sort(),
        [orderC, orderD].sort()
    );
});

test("GET /orders filters by status and isPaid", async () => {
    const cancelled = await apiRequest(server.baseUrl, "/orders?status=cancelled", { token });
    assert.equal(cancelled.status, 200);
    assert.deepEqual(
        cancelled.body.data.map((order: any) => order.id),
        [orderC]
    );

    const paid = await apiRequest(server.baseUrl, "/orders?isPaid=true", { token });
    assert.equal(paid.status, 200);
    assert.deepEqual(
        paid.body.data.map((order: any) => order.id).sort(),
        [orderA, orderC, orderD].sort()
    );

    const unpaid = await apiRequest(server.baseUrl, "/orders?isPaid=false", { token });
    assert.equal(unpaid.status, 200);
    assert.deepEqual(
        unpaid.body.data.map((order: any) => order.id),
        [orderB]
    );

    const combined = await apiRequest(
        server.baseUrl,
        "/orders?status=delivered&isPaid=true",
        { token }
    );
    assert.equal(combined.status, 200);
    assert.deepEqual(
        combined.body.data.map((order: any) => order.id),
        [orderA]
    );
});

test("GET /orders validates all query parameters and caps limit at 100", async () => {
    const badStatus = await apiRequest(server.baseUrl, "/orders?status=bogus", { token });
    assert.equal(badStatus.status, 400);

    const badFrom = await apiRequest(server.baseUrl, "/orders?from=not-a-date", { token });
    assert.equal(badFrom.status, 400);

    const badIsPaid = await apiRequest(server.baseUrl, "/orders?isPaid=maybe", { token });
    assert.equal(badIsPaid.status, 400);

    const reversed = await apiRequest(
        server.baseUrl,
        "/orders?from=2026-02-01&to=2026-01-01",
        { token }
    );
    assert.equal(reversed.status, 400);

    const tooLarge = await apiRequest(server.baseUrl, "/orders?limit=101", { token });
    assert.equal(tooLarge.status, 400);

    const maxAllowed = await apiRequest(server.baseUrl, "/orders?limit=100", { token });
    assert.equal(maxAllowed.status, 200);

    const unknownField = await apiRequest(
        server.baseUrl,
        "/orders?customerEmail=someone@example.com",
        { token }
    );
    assert.equal(unknownField.status, 400);
    assert.equal(unknownField.body.error.code, "VALIDATION_ERROR");

    const arrayParam = await apiRequest(server.baseUrl, "/orders?status=pending&status=shipped", {
        token,
    });
    assert.equal(arrayParam.status, 400);
});
