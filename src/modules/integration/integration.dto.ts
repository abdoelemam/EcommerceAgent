const MAX_PRODUCT_VARIANTS = 100;
const MAX_PRODUCT_IMAGES = 10;
const MAX_VARIANT_IMAGES = 5;
const MAX_DESCRIPTION_LENGTH = 5_000;
const MAX_ORDER_ITEMS = 100;

function toNumber(value: unknown): number {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
}

function toInteger(value: unknown): number {
    return Math.trunc(toNumber(value));
}

export function roundMoney(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toId(value: unknown): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object") {
        const withId = value as { _id?: unknown };
        if (withId._id !== undefined && withId._id !== null) {
            return String(withId._id);
        }
    }
    return String(value);
}

export function toIso(value: unknown): string | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function truncate(value: string, maxLength: number): string {
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength)}...`;
}

function sanitizeImages(images: unknown, limit: number): Array<{ url: string }> {
    if (!Array.isArray(images)) return [];
    const result: Array<{ url: string }> = [];
    for (const image of images) {
        if (result.length >= limit) break;
        if (!image || typeof image !== "object") continue;
        const secureUrl = (image as { secure_url?: unknown }).secure_url;
        if (typeof secureUrl === "string" && secureUrl.length > 0) {
            // Only the public URL is exposed; storage keys are internal.
            result.push({ url: secureUrl });
        }
    }
    return result;
}

export interface ProductDtoOptions {
    detail?: boolean;
}

function variantDto(variant: Record<string, unknown>) {
    const stock = toNumber(variant.stock);
    return {
        id: toId(variant._id),
        color: typeof variant.color === "string" ? variant.color : null,
        size: typeof variant.size === "string" ? variant.size : null,
        stock,
        inStock: stock > 0,
        priceDiff: toNumber(variant.priceDiff),
        images: sanitizeImages(variant.images, MAX_VARIANT_IMAGES),
    };
}

export function productDto(product: Record<string, unknown>, options: ProductDtoOptions = {}) {
    const rawVariants = Array.isArray(product.variants)
        ? (product.variants as Record<string, unknown>[])
        : [];
    const totalStock = rawVariants.reduce(
        (total, variant) => total + toNumber(variant.stock),
        0
    );
    const variants = rawVariants.slice(0, MAX_PRODUCT_VARIANTS).map(variantDto);

    const categoryValue = product.categoryId;
    const categoryObject =
        categoryValue && typeof categoryValue === "object"
            ? (categoryValue as { _id?: unknown; name?: unknown; slug?: unknown })
            : null;
    const category = {
        id: toId(categoryValue),
        name: typeof categoryObject?.name === "string" ? categoryObject.name : null,
        slug: typeof categoryObject?.slug === "string" ? categoryObject.slug : null,
    };

    const brandValue = product.brandId;
    const brandObject =
        brandValue && typeof brandValue === "object"
            ? (brandValue as { _id?: unknown; name?: unknown; slug?: unknown })
            : null;
    const brand =
        brandValue === null || brandValue === undefined
            ? null
            : {
                  id: toId(brandValue),
                  name: typeof brandObject?.name === "string" ? brandObject.name : null,
                  slug: typeof brandObject?.slug === "string" ? brandObject.slug : null,
              };

    return {
        id: toId(product._id),
        name: typeof product.name === "string" ? product.name : "",
        slug: typeof product.slug === "string" ? product.slug : "",
        ...(options.detail
            ? {
                  description: truncate(
                      typeof product.description === "string" ? product.description : "",
                      MAX_DESCRIPTION_LENGTH
                  ),
              }
            : {}),
        price: roundMoney(toNumber(product.price)),
        discount: toNumber(product.discount),
        finalPrice: roundMoney(toNumber(product.finalPrice)),
        inStock: totalStock > 0,
        totalStock,
        category,
        brand,
        images: sanitizeImages(product.images, MAX_PRODUCT_IMAGES),
        variants,
        variantsTruncated: rawVariants.length > variants.length,
        rateAvg: toNumber(product.rateAvg),
        rateCount: toInteger(product.rateCount),
        createdAt: toIso(product.createdAt),
        updatedAt: toIso(product.updatedAt),
    };
}

export function netOrderAmount(order: Record<string, unknown>): number {
    const priceAfterDiscount = toNumber(order.priceAfterDiscount);
    if (priceAfterDiscount > 0) return priceAfterDiscount;
    const totalPrice = toNumber(order.totalPrice);
    const discount = toNumber(order.discount);
    if (discount > 0) return Math.max(0, totalPrice - discount);
    return totalPrice;
}

export function orderDiscountAmount(order: Record<string, unknown>): number {
    const totalPrice = toNumber(order.totalPrice);
    const net = netOrderAmount(order);
    return Math.max(0, totalPrice - net);
}

function orderItemDto(item: Record<string, unknown>) {
    const productValue = item.productId;
    const populated =
        productValue && typeof productValue === "object" && "name" in productValue
            ? (productValue as { _id?: unknown; name?: unknown; slug?: unknown })
            : null;

    const quantity = toInteger(item.quantity);
    const finalPrice = toNumber(item.finalPrice);

    return {
        productId: toId(productValue),
        productName: typeof populated?.name === "string" ? populated.name : null,
        productSlug: typeof populated?.slug === "string" ? populated.slug : null,
        variantId: toId(item.variantId),
        quantity,
        unitPrice: roundMoney(toNumber(item.price)),
        finalPrice: roundMoney(finalPrice),
        lineTotal: roundMoney(finalPrice * quantity),
    };
}

export function orderDto(order: Record<string, unknown>) {
    const rawItems = Array.isArray(order.items)
        ? (order.items as Record<string, unknown>[])
        : [];
    const items = rawItems.slice(0, MAX_ORDER_ITEMS).map(orderItemDto);
    const totalQuantity = rawItems.reduce(
        (total, item) => total + toInteger(item.quantity),
        0
    );
    const totalPrice = toNumber(order.totalPrice);
    const discount = orderDiscountAmount(order);
    const netAmount = netOrderAmount(order);

    return {
        id: toId(order._id),
        status: typeof order.status === "string" ? order.status : null,
        paymentMethod: typeof order.paymentMethod === "string" ? order.paymentMethod : null,
        isPaid: Boolean(order.isPaid),
        paidAt: toIso(order.paidAt),
        totalPrice: roundMoney(totalPrice),
        discount: roundMoney(discount),
        netAmount: roundMoney(netAmount),
        itemCount: rawItems.length,
        totalQuantity,
        items,
        itemsTruncated: rawItems.length > items.length,
        createdAt: toIso(order.createdAt),
        updatedAt: toIso(order.updatedAt),
    };
}

export interface LowStockRow {
    productId: unknown;
    productName: unknown;
    variantId: unknown;
    color: unknown;
    size: unknown;
    stock: unknown;
    price: unknown;
    finalPrice: unknown;
}

export function lowStockVariantDto(row: LowStockRow) {
    return {
        productId: toId(row.productId),
        productName: typeof row.productName === "string" ? row.productName : "",
        variantId: toId(row.variantId),
        color: typeof row.color === "string" ? row.color : null,
        size: typeof row.size === "string" ? row.size : null,
        stock: toInteger(row.stock),
        price: roundMoney(toNumber(row.price)),
        finalPrice: roundMoney(toNumber(row.finalPrice)),
    };
}

export function numeric(value: unknown): number {
    return toNumber(value);
}

export function integer(value: unknown): number {
    return toInteger(value);
}
