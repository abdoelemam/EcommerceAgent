import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Types } from "mongoose";
import productModel from "../../src/model/product.model.js";
import categoryModel from "../../src/model/category.model.js";
import brandModel from "../../src/model/brand.model.js";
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
let categoryId: string;
let brandId: string;
let otherCategoryId: string;
let otherBrandId: string;
let runningShoeId: string;
let trailBootId: string;
let outOfStockId: string;

before(async () => {
    setIntegrationEnv();
    server = await startTestServer();
    await connectTestDatabase("products");
    token = await getAccessToken(server.baseUrl);

    const adminId = new Types.ObjectId();

    const admin = await userModel.create({
        fname: "Secret",
        lname: "Creator",
        email: "creator-secret@example.com",
        password: "hashed-password-should-never-leak",
        phone: "01000000000",
        gender: "male",
        role: "admin",
        createdBy: adminId,
        addresses: [{ street: "1 Admin St", city: "Cairo", country: "EG" }],
    } as never).catch(() => null);

    // Some schemas require createdBy to be a valid ObjectId; a user document
    // is not required for read-only product tests.
    const creatorId = admin?._id ?? adminId;

    const category = await categoryModel.create({
        name: "Shoes",
        slug: "shoes",
        createdBy: creatorId,
    });
    const otherCategory = await categoryModel.create({
        name: "Bags",
        slug: "bags",
        createdBy: creatorId,
    });
    const brand = await brandModel.create({
        name: "Acme",
        slug: "acme",
        image: { secure_url: "https://cdn.example.com/brand.png", key: "brand-internal-key" },
        createdBy: creatorId,
    });
    const otherBrand = await brandModel.create({
        name: "Other",
        slug: "other",
        image: { secure_url: "https://cdn.example.com/other.png", key: "other-internal-key" },
        createdBy: creatorId,
    });

    categoryId = category._id.toString();
    otherCategoryId = otherCategory._id.toString();
    brandId = brand._id.toString();
    otherBrandId = otherBrand._id.toString();

    const runningShoe = await productModel.create({
        name: "Running Shoe",
        slug: "running-shoe",
        description: "A lightweight running shoe for daily training.",
        price: 100,
        discount: 10,
        categoryId: category._id,
        brandId: brand._id,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/shoe.jpg", key: "shoe-secret-key" }],
        variants: [
            { color: "Red", size: "42", stock: 2, priceDiff: 0 },
            {
                color: "Blue",
                size: "43",
                stock: 10,
                priceDiff: 5,
                images: [{ secure_url: "https://cdn.example.com/blue.jpg", key: "blue-secret-key" }],
            },
        ],
    });
    const trailBoot = await productModel.create({
        name: "Trail Boot",
        slug: "trail-boot",
        description: "A rugged boot for trail running and hiking.",
        price: 200,
        discount: 0,
        categoryId: category._id,
        brandId: otherBrand._id,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/boot.jpg", key: "boot-secret-key" }],
        variants: [{ color: "Brown", size: "44", stock: 5, priceDiff: 0 }],
    });
    const outOfStock = await productModel.create({
        name: "Canvas Bag",
        slug: "canvas-bag",
        description: "A simple canvas bag with no stock remaining.",
        price: 50,
        discount: 0,
        categoryId: otherCategory._id,
        brandId: brand._id,
        createdBy: creatorId,
        images: [{ secure_url: "https://cdn.example.com/bag.jpg", key: "bag-secret-key" }],
        variants: [{ color: "Black", size: "N/A", stock: 0, priceDiff: 0 }],
    });

    runningShoeId = runningShoe._id.toString();
    trailBootId = trailBoot._id.toString();
    outOfStockId = outOfStock._id.toString();
});

after(async () => {
    await server.close();
    await disconnectTestDatabase();
});

test("GET /products paginates products and strips internal fields", async () => {
    const firstPage = await apiRequest(server.baseUrl, "/products?page=1&limit=2", { token });
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.body.data.length, 2);
    assert.deepEqual(firstPage.body.pagination, {
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNextPage: true,
        hasPrevPage: false,
    });

    const secondPage = await apiRequest(server.baseUrl, "/products?page=2&limit=2", { token });
    assert.equal(secondPage.status, 200);
    assert.equal(secondPage.body.data.length, 1);
    assert.equal(secondPage.body.pagination.hasPrevPage, true);
    assert.equal(secondPage.body.pagination.hasNextPage, false);

    const listItem = firstPage.body.data[0];
    assert.equal(typeof listItem.totalStock, "number");
    assert.deepEqual(listItem.images[0], { url: listItem.images[0].url });
    assertNoKeys(firstPage.body, [
        "createdBy",
        "email",
        "attributes",
        "key",
        "secure_url",
        "password",
    ]);
    assert.equal(firstPage.text.includes("secret-key"), false);
    assert.equal(firstPage.text.includes("creator-secret@example.com"), false);
    assert.equal(firstPage.text.includes("hashed-password"), false);

    const detail = await apiRequest(server.baseUrl, `/products/${runningShoeId}`, { token });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.name, "Running Shoe");
    assert.equal(detail.body.data.variants.length, 2);
    assert.equal(detail.body.data.variants[0].stock, 2);
    assert.equal(detail.body.data.variants[1].stock, 10);
    assert.equal(detail.body.data.variants[1].images[0].url, "https://cdn.example.com/blue.jpg");
    assertNoKeys(detail.body, ["createdBy", "email", "attributes", "key", "secure_url"]);
    assert.equal(detail.text.includes("blue-secret-key"), false);
});

test("GET /products bounds pagination and rejects unknown query fields", async () => {
    const tooLarge = await apiRequest(server.baseUrl, "/products?limit=101", { token });
    assert.equal(tooLarge.status, 400);
    assert.equal(tooLarge.body.error.code, "VALIDATION_ERROR");

    const zeroPage = await apiRequest(server.baseUrl, "/products?page=0", { token });
    assert.equal(zeroPage.status, 400);

    const unknown = await apiRequest(server.baseUrl, "/products?createdBy=abc", { token });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error.code, "VALIDATION_ERROR");
});

test("GET /products supports search, category, brand and stock filters", async () => {
    const search = await apiRequest(server.baseUrl, "/products?search=RUNNING", { token });
    assert.equal(search.status, 200);
    assert.equal(search.body.pagination.total, 1);
    const names = search.body.data.map((item: any) => item.name);
    assert.deepEqual(names, ["Running Shoe"]);

    const category = await apiRequest(server.baseUrl, `/products?categoryId=${otherCategoryId}`, {
        token,
    });
    assert.equal(category.status, 200);
    assert.deepEqual(
        category.body.data.map((item: any) => item.id),
        [outOfStockId]
    );

    const brand = await apiRequest(server.baseUrl, `/products?brandId=${brandId}`, { token });
    assert.equal(brand.status, 200);
    assert.deepEqual(
        brand.body.data.map((item: any) => item.id).sort(),
        [runningShoeId, outOfStockId].sort()
    );

    const outOfStock = await apiRequest(server.baseUrl, "/products?inStock=false", { token });
    assert.equal(outOfStock.status, 200);
    assert.deepEqual(
        outOfStock.body.data.map((item: any) => item.id),
        [outOfStockId]
    );

    const inStock = await apiRequest(server.baseUrl, "/products?inStock=true", { token });
    assert.equal(inStock.status, 200);
    assert.equal(inStock.body.pagination.total, 2);

    const lowStock = await apiRequest(
        server.baseUrl,
        "/products?inStock=true&lowStockThreshold=2",
        { token }
    );
    assert.equal(lowStock.status, 200);
    assert.deepEqual(
        lowStock.body.data.map((item: any) => item.id),
        [runningShoeId]
    );

    const invalidFilter = await apiRequest(server.baseUrl, "/products?categoryId=123", { token });
    assert.equal(invalidFilter.status, 400);
    assert.equal(invalidFilter.body.error.code, "VALIDATION_ERROR");
});

test("GET /products/:id validates ObjectIds and returns 404 for unknown products", async () => {
    const invalid = await apiRequest(server.baseUrl, "/products/not-an-object-id", { token });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, "VALIDATION_ERROR");

    const missing = await apiRequest(server.baseUrl, "/products/aaaaaaaaaaaaaaaaaaaaaaaa", {
        token,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "NOT_FOUND");
});

test("GET /products/:id returns sanitized details and variants", async () => {
    const response = await apiRequest(server.baseUrl, `/products/${trailBootId}`, { token });
    assert.equal(response.status, 200);
    const product = response.body.data;
    assert.equal(product.id, trailBootId);
    assert.equal(product.name, "Trail Boot");
    assert.equal(product.category.name, "Shoes");
    assert.equal(product.brand.name, "Other");
    assert.equal(product.variants[0].stock, 5);
    assert.equal(product.variants[0].inStock, true);
    assert.equal(product.variants[0].color, "Brown");
    assertNoKeys(response.body, [
        "createdBy",
        "email",
        "attributes",
        "key",
        "secure_url",
        "password",
        "phone",
        "shippingAddress",
    ]);
});

test("GET /analytics/low-stock detects variants using Product.variants[].stock", async () => {
    const defaults = await apiRequest(server.baseUrl, "/analytics/low-stock", { token });
    assert.equal(defaults.status, 200);
    assert.equal(defaults.body.data.threshold, 5);
    assert.equal(defaults.body.data.totalMatched, 3);
    const stocks = defaults.body.data.items.map((item: any) => item.stock);
    assert.deepEqual(stocks, [0, 2, 5]);
    for (const item of defaults.body.data.items) {
        assert.equal(typeof item.productId, "string");
        assert.equal(typeof item.productName, "string");
        assert.equal(typeof item.variantId, "string");
        assert.equal(typeof item.stock, "number");
    }
    assertNoKeys(defaults.body, ["createdBy", "email", "key", "secure_url"]);

    const zero = await apiRequest(server.baseUrl, "/analytics/low-stock?threshold=0", { token });
    assert.equal(zero.status, 200);
    assert.equal(zero.body.data.totalMatched, 1);
    assert.equal(zero.body.data.items[0].stock, 0);
    assert.equal(zero.body.data.items[0].productId, outOfStockId);

    const limited = await apiRequest(server.baseUrl, "/analytics/low-stock?limit=1", { token });
    assert.equal(limited.status, 200);
    assert.equal(limited.body.data.items.length, 1);
    assert.equal(limited.body.data.totalMatched, 3);

    const invalidThreshold = await apiRequest(
        server.baseUrl,
        "/analytics/low-stock?threshold=abc",
        { token }
    );
    assert.equal(invalidThreshold.status, 400);

    const tooLarge = await apiRequest(server.baseUrl, "/analytics/low-stock?limit=201", {
        token,
    });
    assert.equal(tooLarge.status, 400);

    const unknown = await apiRequest(server.baseUrl, "/analytics/low-stock?sort=stock", {
        token,
    });
    assert.equal(unknown.status, 400);
});

test("integration responses never expose internal storage keys or creator PII", async () => {
    const responses = await Promise.all([
        apiRequest(server.baseUrl, "/products", { token }),
        apiRequest(server.baseUrl, `/products/${runningShoeId}`, { token }),
        apiRequest(server.baseUrl, "/analytics/low-stock", { token }),
    ]);
    for (const response of responses) {
        assert.equal(response.status, 200);
        assert.equal(response.text.includes("secret-key"), false);
        assert.equal(response.text.includes("creator-secret@example.com"), false);
        assert.equal(response.text.includes("01000000000"), false);
        assert.equal(response.text.includes("hashed-password"), false);
        assertNoKeys(response.body, ["createdBy", "email", "password", "phone"]);
    }
});
