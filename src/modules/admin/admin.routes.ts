import { Router } from "express";
import { GridFSBucket, ObjectId, type Document } from "mongodb";
import { mongoDb } from "../../config/database.js";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import {
  currentUserId,
  ensureMarketplaceIndexes,
  orders,
  parseObjectId,
  positiveInteger,
  products,
  recalculateProductRating,
  reviews,
  sellerApplications,
  users,
} from "../marketplace.js";

export const adminRouter = Router();
const privateFiles = new GridFSBucket(mongoDb, { bucketName: "digitalProducts" });
const userRoles = ["admin", "seller", "buyer"] as const;
const accountStatuses = ["active", "blocked"] as const;
const orderStatuses = ["pending", "paid", "failed", "cancelled"] as const;
const productStatuses = ["pending", "approved", "rejected", "archived"] as const;

function bodyRecord(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new HttpError(400, "A request body is required");
  }
  return body as Record<string, unknown>;
}

function requiredText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${name} must be 1-${maxLength} characters`);
  }
  return value.trim();
}

function safeRegex(value: string): RegExp {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

adminRouter.use(verifyToken, verifyAdmin);

adminRouter.get(
  "/users",
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.role === "string") {
      if (!userRoles.includes(req.query.role as (typeof userRoles)[number])) throw new HttpError(400, "Unsupported user role");
      filter.role = req.query.role;
    }
    if (typeof req.query.status === "string") {
      if (!accountStatuses.includes(req.query.status as (typeof accountStatuses)[number])) throw new HttpError(400, "Unsupported account status");
      filter.status = req.query.status;
    }
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const regex = safeRegex(req.query.search.trim().slice(0, 100));
      filter.$or = [{ name: regex }, { email: regex }];
    }
    const projection = { name: 1, email: 1, role: 1, status: 1, image: 1, createdAt: 1 };
    const [items, total] = await Promise.all([
      users.find(filter, { projection }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      users.countDocuments(filter),
    ]);
    res.json({ users: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.patch(
  "/users/:id/role",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "user id");
    const body = bodyRecord(req.body);
    if (!userRoles.includes(body.role as (typeof userRoles)[number])) throw new HttpError(400, "Role must be admin, seller, or buyer");
    const target = await users.findOne({ _id: id });
    if (!target) throw new HttpError(404, "User not found");
    const nextRole = body.role as string;
    if (target.role === "admin" && target.status !== "blocked" && nextRole !== "admin") {
      const activeAdmins = await users.countDocuments({ role: "admin", status: { $ne: "blocked" } });
      if (activeAdmins <= 1) throw new HttpError(409, "The last active admin cannot be demoted");
    }
    await users.updateOne({ _id: id }, { $set: { role: nextRole, updatedAt: new Date() } });
    res.json({ message: "User role updated" });
  }),
);

adminRouter.post(
  "/users/:id/block",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "user id");
    const target = await users.findOne({ _id: id });
    if (!target) throw new HttpError(404, "User not found");
    if (String(id) === currentUserId(req)) throw new HttpError(409, "You cannot block your own admin account");
    if (target.role === "admin" && target.status !== "blocked") {
      const activeAdmins = await users.countDocuments({ role: "admin", status: { $ne: "blocked" } });
      if (activeAdmins <= 1) throw new HttpError(409, "The last active admin cannot be blocked");
    }
    await users.updateOne({ _id: id }, { $set: { status: "blocked", updatedAt: new Date() } });
    res.json({ message: "User blocked" });
  }),
);

adminRouter.post(
  "/users/:id/unblock",
  asyncHandler(async (req, res) => {
    const result = await users.updateOne(
      { _id: parseObjectId(req.params.id, "user id") },
      { $set: { status: "active", updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "User not found");
    res.json({ message: "User unblocked" });
  }),
);

adminRouter.get(
  "/seller-applications",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.status === "string") {
      if (!["pending", "approved", "rejected"].includes(req.query.status)) throw new HttpError(400, "Unsupported application status");
      filter.status = req.query.status;
    }
    const [items, total] = await Promise.all([
      sellerApplications.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { applicant: { $convert: { input: "$userId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "users", localField: "applicant", foreignField: "_id", as: "user" } },
        { $unwind: "$user" },
        { $project: { "user.name": 1, "user.email": 1, "user.image": 1, userId: 1, storeName: 1, storeDescription: 1, status: 1, rejectionReason: 1, createdAt: 1 } },
      ]).toArray(),
      sellerApplications.countDocuments(filter),
    ]);
    res.json({ applications: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.patch(
  "/seller-applications/:id",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "application id");
    const body = bodyRecord(req.body);
    if (body.action !== "approve" && body.action !== "reject") throw new HttpError(400, "Action must be approve or reject");
    const reason = body.action === "reject" ? requiredText(body.reason, "Rejection reason", 1000) : undefined;
    const application = await sellerApplications.findOne({ _id: id, status: "pending" });
    if (!application) throw new HttpError(404, "Pending seller application not found");
    const applicant = await users.findOne({ _id: parseObjectId(application.userId, "applicant id") });
    if (!applicant) throw new HttpError(409, "Applicant account no longer exists");
    const status = body.action === "approve" ? "approved" : "rejected";
    const result = await sellerApplications.updateOne(
      { _id: id, status: "pending" },
      { $set: { status, ...(reason ? { rejectionReason: reason } : {}), reviewedBy: currentUserId(req), reviewedAt: new Date(), updatedAt: new Date() } },
    );
    if (!result.modifiedCount) throw new HttpError(409, "Application was already reviewed");
    if (status === "approved") {
      await users.updateOne({ _id: applicant._id }, { $set: { role: "seller", updatedAt: new Date() } });
    }
    res.json({ message: `Seller application ${status}` });
  }),
);

adminRouter.get(
  "/products",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.status === "string") {
      if (!productStatuses.includes(req.query.status as (typeof productStatuses)[number])) throw new HttpError(400, "Unsupported product status");
      filter.status = req.query.status;
    }
    const [items, total] = await Promise.all([
      products.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { seller: { $convert: { input: "$sellerId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "users", localField: "seller", foreignField: "_id", as: "creator" } },
        { $unwind: "$creator" },
        { $project: { fileId: 0, fileName: 0, "creator.email": 0 } },
      ]).toArray(),
      products.countDocuments(filter),
    ]);
    res.json({ products: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.post(
  "/products/:id/approve",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "product id");
    const product = await products.findOne({ _id: id, status: { $in: ["pending", "rejected"] } });
    if (!product) throw new HttpError(404, "Pending or rejected product not found");
    if (!product.fileId) throw new HttpError(409, "Product must include a private digital file before approval");
    await products.updateOne(
      { _id: id, status: { $in: ["pending", "rejected"] } },
      { $set: { status: "approved", updatedAt: new Date() }, $unset: { rejectionReason: "" } },
    );
    res.json({ message: "Product approved" });
  }),
);

adminRouter.post(
  "/products/:id/reject",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "product id");
    const reason = requiredText(bodyRecord(req.body).reason, "Rejection reason", 1000);
    const result = await products.updateOne(
      { _id: id, status: { $in: ["pending", "approved"] } },
      { $set: { status: "rejected", rejectionReason: reason, updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Pending or approved product not found");
    res.json({ message: "Product rejected" });
  }),
);

adminRouter.post(
  "/products/:id/archive",
  asyncHandler(async (req, res) => {
    const result = await products.updateOne(
      { _id: parseObjectId(req.params.id, "product id"), status: { $ne: "archived" } },
      { $set: { status: "archived", updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Product not found or already archived");
    res.json({ message: "Product archived" });
  }),
);

adminRouter.post(
  "/products/:id/unarchive",
  asyncHandler(async (req, res) => {
    const result = await products.updateOne(
      { _id: parseObjectId(req.params.id, "product id"), status: "archived" },
      { $set: { status: "pending", updatedAt: new Date() } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Archived product not found");
    res.json({ message: "Product returned to pending approval" });
  }),
);

adminRouter.delete(
  "/products/:id",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "product id");
    const product = await products.findOne({ _id: id });
    if (!product) throw new HttpError(404, "Product not found");
    const activeOrders = await orders.countDocuments({
      status: { $in: ["pending", "paid"] },
      "items.productId": String(id),
    });
    if (product.totalSales > 0 || activeOrders > 0) throw new HttpError(409, "Products with purchases or pending payments must be archived, not deleted");
    if (product.fileId) await privateFiles.delete(product.fileId);
    await reviews.deleteMany({ productId: String(id) });
    await products.deleteOne({ _id: id });
    res.json({ message: "Product deleted" });
  }),
);

function orderFilter(req: Parameters<Parameters<typeof asyncHandler>[0]>[0]) {
  const filter: Document = {};
  if (typeof req.query.status === "string") {
    if (!orderStatuses.includes(req.query.status as (typeof orderStatuses)[number])) throw new HttpError(400, "Unsupported order status");
    filter.status = req.query.status;
  }
  if (typeof req.query.search === "string" && req.query.search.trim()) {
    const search = req.query.search.trim().slice(0, 100);
    const conditions: Document[] = [{ buyerEmail: safeRegex(search) }];
    if (ObjectId.isValid(search)) conditions.push({ _id: new ObjectId(search) });
    filter.$or = conditions;
  }
  return filter;
}

adminRouter.get(
  "/orders",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter = orderFilter(req);
    const [items, total] = await Promise.all([
      orders.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        .project({ paymentValidation: 0 }).toArray(),
      orders.countDocuments(filter),
    ]);
    res.json({ orders: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.get(
  "/orders/:id",
  asyncHandler(async (req, res) => {
    const order = await orders.findOne({ _id: parseObjectId(req.params.id, "order id") });
    if (!order) throw new HttpError(404, "Order not found");
    const { paymentValidation, ...safeOrder } = order;
    res.json({
      order: {
        ...safeOrder,
        paymentValidation: paymentValidation
          ? {
              gatewayStatus: paymentValidation.gatewayStatus,
              validatedAt: paymentValidation.validatedAt,
            }
          : null,
      },
    });
  }),
);

adminRouter.get(
  "/payments",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.status === "string") {
      if (!orderStatuses.includes(req.query.status as (typeof orderStatuses)[number])) throw new HttpError(400, "Unsupported payment status");
      filter.status = req.query.status;
    }
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      filter.transactionId = safeRegex(req.query.search.trim().slice(0, 100));
    }
    const [items, total] = await Promise.all([
      orders.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $project: {
          buyerEmail: 1,
          amount: 1,
          status: 1,
          gateway: 1,
          transactionId: 1,
          createdAt: 1,
          paidAt: 1,
          validationStatus: "$paymentValidation.gatewayStatus",
          validatedAt: "$paymentValidation.validatedAt",
        } },
      ]).toArray(),
      orders.countDocuments(filter),
    ]);
    res.json({ payments: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.get(
  "/reviews",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 20, 100);
    const filter: Document = {};
    if (typeof req.query.status === "string") {
      if (req.query.status === "removed") filter.isRemoved = true;
      else if (req.query.status === "active") filter.isRemoved = { $ne: true };
      else throw new HttpError(400, "Review status must be active or removed");
    }
    const [items, total] = await Promise.all([
      reviews.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { reviewer: { $convert: { input: "$buyerId", to: "objectId", onError: null, onNull: null } }, product: { $convert: { input: "$productId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "users", localField: "reviewer", foreignField: "_id", as: "user" } },
        { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "productInfo" } },
        { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },
        { $unwind: { path: "$productInfo", preserveNullAndEmptyArrays: true } },
        { $project: { rating: 1, comment: 1, createdAt: 1, isRemoved: 1, moderationReason: 1, reviewerName: "$user.name", productName: "$productInfo.name" } },
      ]).toArray(),
      reviews.countDocuments(filter),
    ]);
    res.json({ reviews: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

adminRouter.delete(
  "/reviews/:id",
  asyncHandler(async (req, res) => {
    const id = parseObjectId(req.params.id, "review id");
    const reason = requiredText(bodyRecord(req.body).reason, "Moderation reason", 1000);
    const review = await reviews.findOne({ _id: id, isRemoved: { $ne: true } });
    if (!review) throw new HttpError(404, "Review not found");
    await reviews.updateOne(
      { _id: id, isRemoved: { $ne: true } },
      { $set: {
        isRemoved: true,
        moderationReason: reason,
        moderatedBy: currentUserId(req),
        moderatedAt: new Date(),
      } },
    );
    await recalculateProductRating(review.productId);
    res.json({ message: "Review removed" });
  }),
);
