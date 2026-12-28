import { Router } from "express";
import { ObjectId } from "mongodb";
import { verifyBuyer, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import { currentUserId, ensureMarketplaceIndexes, orders, parseObjectId, positiveInteger, products, reviews } from "../marketplace.js";

export const reviewsRouter = Router();

async function updateProductRating(productId: string) {
  const [aggregate] = await reviews.aggregate([
    { $match: { productId, isRemoved: { $ne: true } } },
    { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]).toArray();
  await products.updateOne(
    { _id: parseObjectId(productId) },
    { $set: {
      ratingAverage: aggregate ? Math.round(Number(aggregate.average) * 100) / 100 : 0,
      ratingCount: aggregate ? Number(aggregate.count) : 0,
      updatedAt: new Date(),
    } },
  );
}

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
    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 10, 100);
    const filter = { productId, isRemoved: { $ne: true } };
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
    await updateProductRating(productId);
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
    await updateProductRating(review.productId);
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
    await updateProductRating(review.productId);
    res.json({ message: "Review deleted" });
  }),
);
