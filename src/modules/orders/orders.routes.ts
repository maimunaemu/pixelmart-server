import { randomUUID } from "node:crypto";
import { Router, type Request } from "express";
import { ObjectId } from "mongodb";
import { verifyBuyer, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import {
  currentUserId,
  ensureMarketplaceIndexes,
  orders,
  parseObjectId,
  positiveInteger,
  products,
  type Order,
  type OrderItem,
} from "../marketplace.js";

export const ordersRouter = Router();
const sslSandbox = "https://sandbox.sslcommerz.com";
const sslLive = "https://securepay.sslcommerz.com";

type CheckoutCustomer = {
  name: string;
  phone: string;
  address: string;
  city: string;
  postcode: string;
  country: string;
};

function configuredUrls() {
  const serverUrl = process.env.SERVER_PUBLIC_URL?.replace(/\/+$/, "");
  const clientUrl = process.env.CLIENT_URL?.replace(/\/+$/, "");
  if (!serverUrl || !clientUrl) throw new HttpError(503, "SERVER_PUBLIC_URL and CLIENT_URL must be configured for payments");
  return { serverUrl, clientUrl };
}

function sslCredentials() {
  const storeId = process.env.SSL_STORE_ID?.trim();
  const storePassword = process.env.SSL_STORE_PASSWORD?.trim();
  if (!storeId || !storePassword || storeId.startsWith("replace-") || storePassword.startsWith("replace-")) {
    throw new HttpError(503, "SSLCommerz credentials are not configured");
  }
  return { storeId, storePassword, live: process.env.SSL_IS_LIVE === "true" };
}

function objectBody(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HttpError(400, "A checkout request body is required");
  }
  return value as Record<string, unknown>;
}

function checkoutCustomer(value: unknown): CheckoutCustomer {
  const body = objectBody(value);
  function requiredField(field: keyof CheckoutCustomer, maxLength: number): string {
    const fieldValue = body[field];
    if (typeof fieldValue !== "string" || !fieldValue.trim() || fieldValue.trim().length > maxLength) {
      throw new HttpError(400, `Customer ${field} must be 1-${maxLength} characters`);
    }
    return fieldValue.trim();
  }
  return {
    name: requiredField("name", 100),
    phone: requiredField("phone", 32),
    address: requiredField("address", 200),
    city: requiredField("city", 100),
    postcode: requiredField("postcode", 20),
    country: requiredField("country", 56),
  };
}

async function initiateGateway(order: Order, customer: CheckoutCustomer) {
  const credentials = sslCredentials();
  const { serverUrl } = configuredUrls();
  const origin = credentials.live ? sslLive : sslSandbox;
  const parameters = new URLSearchParams({
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    total_amount: order.amount.toFixed(2),
    currency: "BDT",
    tran_id: order.transactionId,
    success_url: `${serverUrl}/api/payments/success`,
    fail_url: `${serverUrl}/api/payments/fail`,
    cancel_url: `${serverUrl}/api/payments/cancel`,
    ipn_url: `${serverUrl}/api/payments/ipn`,
    shipping_method: "NO",
    product_name: order.items.map((item) => item.name).join(", ").slice(0, 250),
    product_category: "Digital products",
    product_profile: "non-physical-goods",
    cus_name: customer.name,
    cus_email: order.buyerEmail,
    cus_add1: customer.address,
    cus_city: customer.city,
    cus_postcode: customer.postcode,
    cus_country: customer.country,
    cus_phone: customer.phone,
  });
  const response = await fetch(`${origin}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: parameters,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new HttpError(502, `SSLCommerz initialization failed (${response.status})`);
  const payload: unknown = await response.json();
  if (typeof payload !== "object" || payload === null || !("GatewayPageURL" in payload)) {
    throw new HttpError(502, "SSLCommerz returned an invalid session response");
  }
  const gatewayUrl = payload.GatewayPageURL;
  if (typeof gatewayUrl !== "string" || !gatewayUrl.startsWith("https://")) {
    throw new HttpError(502, "SSLCommerz did not provide a secure payment URL");
  }
  return gatewayUrl;
}

function callbackValue(req: Request, key: string): string | undefined {
  const body: unknown = req.body;
  if (typeof body === "object" && body !== null && key in body) {
    const value = (body as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  const queryValue = req.query[key];
  return typeof queryValue === "string" ? queryValue : undefined;
}

async function validatedPayment(transactionId: string, valId: string) {
  const order = await orders.findOne({ transactionId });
  if (!order) throw new HttpError(404, "Payment order not found");
  if (order.status === "paid") return { order, valid: true };
  if (order.status !== "pending") return { order, valid: false };

  const credentials = sslCredentials();
  const origin = credentials.live ? sslLive : sslSandbox;
  const query = new URLSearchParams({
    val_id: valId,
    store_id: credentials.storeId,
    store_passwd: credentials.storePassword,
    format: "json",
  });
  const response = await fetch(`${origin}/validator/api/validationserverAPI.php?${query}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new HttpError(502, `SSLCommerz validation failed (${response.status})`);
  const result: unknown = await response.json();
  if (typeof result !== "object" || result === null) throw new HttpError(502, "SSLCommerz returned invalid validation data");
  const details = result as Record<string, unknown>;
  const receivedAmount = Number(details.amount);
  const amountMatches = Number.isFinite(receivedAmount) && Math.abs(receivedAmount - order.amount) < 0.01;
  const statusValid = details.status === "VALID" || details.status === "VALIDATED";
  const valid = statusValid &&
    details.tran_id === transactionId &&
    details.currency === "BDT" &&
    amountMatches;
  return { order, valid, details };
}

async function finalizePayment(transactionId: string, valId: string) {
  const validation = await validatedPayment(transactionId, valId);
  const { order, valid } = validation;
  if (!valid) {
    const details = validation.details;
    await orders.updateOne(
      { _id: order._id, status: "pending" },
      { $set: {
        status: "failed",
        paymentStatusReason: "Gateway validation failed or amount did not match",
        paymentValidation: {
          valId,
          validatedAt: new Date(),
          gatewayStatus: typeof details?.status === "string" ? details.status : "INVALID",
          receivedAmount: Number.isFinite(Number(details?.amount)) ? Number(details?.amount) : null,
        },
      } },
    );
    return false;
  }
  if (order.status === "paid") return true;
  const details = validation.details;
  const update = await orders.updateOne(
    { _id: order._id, status: "pending", transactionId },
    { $set: {
      status: "paid",
      paidAt: new Date(),
      paymentValidation: {
        valId,
        validatedAt: new Date(),
        bankTransactionId: typeof details?.bank_tran_id === "string" ? details.bank_tran_id : undefined,
        gatewayStatus: typeof details?.status === "string" ? details.status : "VALID",
      },
    } },
  );
  if (update.modifiedCount === 1) {
    await Promise.all(order.items.map((item) => products.updateOne(
      { _id: parseObjectId(item.productId), status: { $in: ["approved", "archived"] } },
      { $inc: { totalSales: item.quantity } },
    )));
    return true;
  }
  const latest = await orders.findOne({ _id: order._id, status: "paid" }, { projection: { _id: 1 } });
  return latest !== null;
}

ordersRouter.post(
  "/checkout",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const body = objectBody(req.body);
    const customer = checkoutCustomer(body.customer);
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
      throw new HttpError(400, "Checkout requires between 1 and 50 cart items");
    }
    const requested = new Map<string, number>();
    for (const rawItem of body.items) {
      if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
        throw new HttpError(400, "Each cart item must include a productId and quantity");
      }
      const item = rawItem as Record<string, unknown>;
      const productId = String(parseObjectId(String(item.productId ?? ""), "productId"));
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
        throw new HttpError(400, "Cart quantity must be an integer from 1 to 20");
      }
      requested.set(productId, (requested.get(productId) ?? 0) + quantity);
    }
    if ([...requested.values()].some((quantity) => quantity > 20)) {
      throw new HttpError(400, "A product quantity cannot exceed 20");
    }
    const buyerId = currentUserId(req);
    const productIds = [...requested.keys()];
    const catalog = await products.find({
      _id: { $in: productIds.map((id) => new ObjectId(id)) },
      status: "approved",
      fileId: { $exists: true },
    }).toArray();
    if (catalog.length !== productIds.length) throw new HttpError(409, "One or more cart products are unavailable");
    if (catalog.some((product) => product.sellerId === buyerId)) {
      throw new HttpError(403, "You cannot purchase your own product");
    }
    const items: OrderItem[] = catalog.map((product) => ({
      productId: String(product._id),
      sellerId: product.sellerId,
      name: product.name,
      price: product.discountPrice != null && product.discountPrice > 0
        ? product.discountPrice
        : product.price,
      quantity: requested.get(String(product._id)) ?? 1,
    }));
    const amount = Math.round(items.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100;
    if (amount <= 0) throw new HttpError(400, "Checkout total must be greater than zero");
    configuredUrls();
    const order: Order = {
      _id: new ObjectId(),
      buyerId,
      buyerEmail: req.authUser?.email ?? "",
      items,
      subtotal: amount,
      amount,
      status: "pending",
      transactionId: randomUUID(),
      gateway: "sslcommerz",
      createdAt: new Date(),
    };
    await orders.insertOne(order);
    try {
      const gatewayUrl = await initiateGateway(order, customer);
      res.status(201).json({
        orderId: String(order._id),
        transactionId: order.transactionId,
        amount: order.amount,
        gatewayUrl,
      });
    } catch (error) {
      await orders.updateOne({ _id: order._id, status: "pending" }, { $set: { status: "failed", paymentStatusReason: "Payment session initialization failed" } });
      throw error;
    }
  }),
);

ordersRouter.get(
  "/mine",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter = { buyerId: currentUserId(req) };
    const [items, total] = await Promise.all([
      orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        .project({ paymentValidation: 0 }).toArray(),
      orders.countDocuments(filter),
    ]);
    res.json({ orders: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

ordersRouter.get(
  "/:id",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const order = await orders.findOne(
      { _id: parseObjectId(req.params.id), buyerId: currentUserId(req) },
      { projection: { paymentValidation: 0 } },
    );
    if (!order) throw new HttpError(404, "Order not found");
    res.json({ order });
  }),
);

const paymentsRouter = Router();

paymentsRouter.post(
  "/success",
  asyncHandler(async (req, res) => {
    const { clientUrl } = configuredUrls();
    const transactionId = callbackValue(req, "tran_id");
    const valId = callbackValue(req, "val_id");
    if (!transactionId || !valId) {
      res.redirect(303, `${clientUrl}/payment/failed`);
      return;
    }

    let success = false;
    try {
      success = await finalizePayment(transactionId, valId);
    } catch (error) {
      console.error("[SSLCommerz] success callback could not be validated", error);
    }

    let orderId: string | undefined;
    try {
      const order = await orders.findOne({ transactionId }, { projection: { _id: 1 } });
      if (order) orderId = String(order._id);
    } catch (error) {
      console.error("[SSLCommerz] success callback could not load its order", error);
    }

    const destination = `${clientUrl}/payment/${success ? "success" : "failed"}${orderId ? `?orderId=${encodeURIComponent(orderId)}` : ""}`;
    res.redirect(303, destination);
  }),
);

paymentsRouter.post(
  "/fail",
  asyncHandler(async (req, res) => {
    const transactionId = callbackValue(req, "tran_id");
    if (transactionId) {
      await orders.updateOne(
        { transactionId, status: "pending" },
        { $set: { status: "failed", paymentStatusReason: "Payment gateway reported failure" } },
      );
    }
    const { clientUrl } = configuredUrls();
    res.redirect(303, `${clientUrl}/payment/failed`);
  }),
);

paymentsRouter.post(
  "/cancel",
  asyncHandler(async (req, res) => {
    const transactionId = callbackValue(req, "tran_id");
    if (transactionId) {
      await orders.updateOne(
        { transactionId, status: "pending" },
        { $set: { status: "cancelled", paymentStatusReason: "Payment was cancelled" } },
      );
    }
    const { clientUrl } = configuredUrls();
    res.redirect(303, `${clientUrl}/payment/cancelled`);
  }),
);

paymentsRouter.post(
  "/ipn",
  asyncHandler(async (req, res) => {
    const transactionId = callbackValue(req, "tran_id");
    const valId = callbackValue(req, "val_id");
    if (!transactionId || !valId) {
      res.status(400).send("Missing validation identifiers");
      return;
    }
    await finalizePayment(transactionId, valId);
    res.status(200).send("IPN processed");
  }),
);

export { paymentsRouter };
