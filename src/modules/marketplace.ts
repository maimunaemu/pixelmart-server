import { ObjectId, type Document } from "mongodb";
import { mongoDb } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";

export type ProductStatus = "pending" | "approved" | "rejected" | "archived";

export interface Product extends Document {
  _id: ObjectId;
  sellerId: string;
  name: string;
  shortDescription: string;
  description: string;
  categoryId: string;
  categoryName: string;
  thumbnail: string;
  previewImages: string[];
  price: number;
  discountPrice?: number | null;
  tags: string[];
  fileType: string;
  fileSize: number;
  fileId?: ObjectId;
  fileName?: string;
  status: ProductStatus;
  rejectionReason?: string;
  ratingAverage: number;
  ratingCount: number;
  totalSales: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderItem {
  productId: string;
  sellerId: string;
  name: string;
  price: number;
  quantity: number;
  lastDownloadedAt?: Date;
}

export interface Order extends Document {
  _id: ObjectId;
  buyerId: string;
  buyerEmail: string;
  items: OrderItem[];
  subtotal: number;
  amount: number;
  status: "pending" | "paid" | "failed" | "cancelled";
  transactionId: string;
  gateway: "sslcommerz" | "demo";
  createdAt: Date;
  paidAt?: Date;
  paymentValidation?: {
    valId: string;
    validatedAt: Date;
    bankTransactionId?: string;
    gatewayStatus?: string;
    receivedAmount?: number | null;
  };
}

export const products = mongoDb.collection<Product>("products");
export const orders = mongoDb.collection<Order>("orders");
export const users = mongoDb.collection<Document & {
  _id: ObjectId;
  name: string;
  email: string;
  role?: string;
  status?: string;
  image?: string | null;
}>("users");
export const categories = mongoDb.collection<Document & {
  _id: ObjectId;
  name: string;
  slug: string;
  isActive: boolean;
}>("categories");
export const reviews = mongoDb.collection<Document & {
  _id: ObjectId;
  productId: string;
  buyerId: string;
  sellerId: string;
  rating: number;
  comment: string;
  createdAt: Date;
  updatedAt: Date;
}>("reviews");
export const sellerApplications = mongoDb.collection<Document & {
  _id: ObjectId;
  userId: string;
  status: "pending" | "approved" | "rejected";
  storeName: string;
  createdAt: Date;
}>("sellerApplications");

export async function recalculateProductRating(productId: string): Promise<void> {
  const [rating] = await reviews.aggregate([
    { $match: { productId, isRemoved: { $ne: true }, isDemoData: { $ne: true } } },
    { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]).toArray();
  await products.updateOne(
    { _id: parseObjectId(productId) },
    { $set: {
      ratingAverage: rating ? Math.round(Number(rating.average) * 100) / 100 : 0,
      ratingCount: rating ? Number(rating.count) : 0,
      updatedAt: new Date(),
    } },
  );
}

const createIndexes = [
  () => users.createIndex({ role: 1, status: 1 }, { name: "role_status" }),
  () => users.createIndex({ demoSeedKey: 1 }, { unique: true, sparse: true, name: "demo_user_seed_key" }),
  () => categories.createIndex({ slug: 1 }, { unique: true, name: "category_slug" }),
  () => categories.createIndex({ isActive: 1, name: 1 }, { name: "active_categories" }),
  () => products.createIndex({ status: 1, createdAt: -1 }, { name: "public_recent" }),
  () => products.createIndex({ sellerId: 1, status: 1, createdAt: -1 }, { name: "seller_products" }),
  () => products.createIndex({ categoryId: 1, status: 1 }, { name: "category_products" }),
  () => products.createIndex({ status: 1, totalSales: -1 }, { name: "popular_products" }),
  () => products.createIndex({ status: 1, ratingAverage: -1 }, { name: "rated_products" }),
  () => products.createIndex({ demoSeedKey: 1 }, { unique: true, sparse: true, name: "demo_product_seed_key" }),
  () => products.createIndex(
    { name: "text", description: "text", shortDescription: "text", tags: "text" },
    { name: "product_search" },
  ),
  () => orders.createIndex({ buyerId: 1, createdAt: -1 }, { name: "buyer_orders" }),
  () => orders.createIndex({ status: 1, createdAt: -1 }, { name: "order_status_date" }),
  () => orders.createIndex({ transactionId: 1 }, { unique: true, name: "order_transaction" }),
  () => orders.createIndex({ demoSeedKey: 1 }, { unique: true, sparse: true, name: "demo_order_seed_key" }),
  () => orders.createIndex({ "items.sellerId": 1, status: 1, paidAt: -1 }, { name: "seller_sales" }),
  () => reviews.createIndex({ productId: 1, buyerId: 1 }, { unique: true, name: "one_review_per_buyer" }),
  () => reviews.createIndex({ productId: 1, createdAt: -1 }, { name: "product_reviews" }),
  () => reviews.createIndex({ sellerId: 1, createdAt: -1 }, { name: "seller_reviews" }),
  () => reviews.createIndex({ demoSeedKey: 1 }, { unique: true, sparse: true, name: "demo_review_seed_key" }),
  () => sellerApplications.createIndex({ userId: 1 }, { unique: true, name: "one_seller_application" }),
  () => sellerApplications.createIndex({ status: 1, createdAt: -1 }, { name: "application_status" }),
];

let indexesReady: Promise<void> | undefined;

export function ensureMarketplaceIndexes(): Promise<void> {
  indexesReady ??= Promise.all(
    createIndexes.map((createIndex) => createIndex()),
  ).then(() => undefined).catch((error: unknown) => {
    indexesReady = undefined;
    throw error;
  });
  return indexesReady;
}

export function parseObjectId(value: string, label = "id"): ObjectId {
  if (!ObjectId.isValid(value)) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return new ObjectId(value);
}

export function currentUserId(req: import("express").Request): string {
  if (!req.authUser) {
    throw new HttpError(401, "Authentication required");
  }
  return req.authUser.id;
}

export function positiveInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, "Pagination values must be positive integers");
  }
  return Math.min(parsed, max);
}
