import { Router } from "express";
import { ObjectId } from "mongodb";
import { verifyBuyer, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import { currentUserId, ensureMarketplaceIndexes, orders, parseObjectId, positiveInteger, products, recalculateProductRating, reviews } from "../marketplace.js";

export const reviewsRouter = Router();

reviewsRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 10, 100);
    const filter: Record<string, unknown> = { isRemoved: { $ne: true }, isDemoData: { $ne: true } };
    if (req.query.rating !== undefined) {
      const rating = Number(req.query.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        throw new HttpError(400, "Rating filter must be 1-5");
      }
      filter.rating = rating;
    }
    if (typeof req.query.productId === "string") {
      filter.productId = String(parseObjectId(req.query.productId, "productId"));
    }
    const [result] = await reviews.aggregate([
      { $match: filter },
      { $addFields: {
        reviewer: { $convert: { input: "$buyerId", to: "objectId", onError: null, onNull: null } },
        product: { $convert: { input: "$productId", to: "objectId", onError: null, onNull: null } },
      } },
      { $lookup: { from: "users", localField: "reviewer", foreignField: "_id", as: "buyer" } },
      { $lookup: { from: "products", localField: "product", foreignField: "_id", as: "productInfo" } },
      { $unwind: "$buyer" },
      { $unwind: "$productInfo" },
      { $match: { "productInfo.status": "approved" } },
      { $sort: { createdAt: -1 } },
      { $facet: {
        reviews: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          { $project: {
            rating: 1,
            comment: 1,
            createdAt: 1,
            reviewerName: "$buyer.name",
            reviewerImage: "$buyer.image",
            productId: 1,
            productName: "$productInfo.name",
            productThumbnail: "$productInfo.thumbnail",
          } },
        ],
        total: [{ $count: "count" }],
      } },
    ]).toArray();
    const total = result?.total[0]?.count ?? 0;
    res.json({
      reviews: result?.reviews ?? [],
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  }),
);

function reviewInput(body: unknown) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "A review is required");
  const input = body as Record<string, unknown>;
  const rating = Number(input.rating);
  const comment = typeof input.comment === "string" ? input.comment.trim() : "";
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new HttpError(400, "Rating must be an integer from 1 to 5");
  if (!comment || comment.length > 2000) throw new HttpError(400, "Review comment must be 1-2000 characters");
  return { rating, comment };
}

reviewsRouter.get(
  "/product/:productId",
  asyncHandler(async (req, res) => {
    const productId = String(parseObjectId(req.params.productId));
    if (!await products.findOne({ _id: new ObjectId(productId), status: "approved" }, { projection: { _id: 1 } })) {
      throw new HttpError(404, "Approved product not found");
    }
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 10, 100);
    const filter = { productId, isRemoved: { $ne: true }, isDemoData: { $ne: true } };
    const [items, total] = await Promise.all([
      reviews.aggregate([
        { $match: filter },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
        { $addFields: { reviewer: { $convert: { input: "$buyerId", to: "objectId", onError: null, onNull: null } } } },
        { $lookup: { from: "users", localField: "reviewer", foreignField: "_id", as: "buyer" } },
        { $unwind: "$buyer" },
        { $project: { rating: 1, comment: 1, createdAt: 1, reviewerName: "$buyer.name", reviewerImage: "$buyer.image" } },
      ]).toArray(),
      reviews.countDocuments(filter),
    ]);
    res.json({ reviews: items, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } });
  }),
);

reviewsRouter.post(
  "/",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const productId = String(parseObjectId(String(req.body?.productId ?? ""), "productId"));
    const product = await products.findOne({ _id: new ObjectId(productId), status: "approved" });
    if (!product) throw new HttpError(404, "Approved product not found");
    const buyerId = currentUserId(req);
    if (product.sellerId === buyerId) throw new HttpError(403, "You cannot review your own product");
    const purchase = await orders.findOne({ buyerId, status: "paid", "items.productId": productId });
    if (!purchase) throw new HttpError(403, "Only verified buyers can review this product");
    const { rating, comment } = reviewInput(req.body);
    const now = new Date();
    try {
      await reviews.insertOne({ _id: new ObjectId(), productId, buyerId, sellerId: product.sellerId, rating, comment, createdAt: now, updatedAt: now });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new HttpError(409, "You have already reviewed this product");
      }
      throw error;
    }
    await recalculateProductRating(productId);
    res.status(201).json({ message: "Review submitted" });
  }),
);

reviewsRouter.patch(
  "/:id",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const reviewId = parseObjectId(req.params.id, "review id");
    const review = await reviews.findOne({ _id: reviewId, buyerId: currentUserId(req), isRemoved: { $ne: true } });
    if (!review) throw new HttpError(404, "Review not found");
    const { rating, comment } = reviewInput(req.body);
    await reviews.updateOne({ _id: reviewId }, { $set: { rating, comment, updatedAt: new Date() } });
    await recalculateProductRating(review.productId);
    res.json({ message: "Review updated" });
  }),
);

reviewsRouter.delete(
  "/:id",
  verifyToken,
  verifyBuyer,
  asyncHandler(async (req, res) => {
    const review = await reviews.findOneAndDelete({
      _id: parseObjectId(req.params.id, "review id"),
      buyerId: currentUserId(req),
      isRemoved: { $ne: true },
    });
    if (!review) throw new HttpError(404, "Review not found");
    await recalculateProductRating(review.productId);
    res.json({ message: "Review deleted" });
  }),
);
