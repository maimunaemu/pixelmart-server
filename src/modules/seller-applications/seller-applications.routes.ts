import { Router } from "express";
import { ObjectId } from "mongodb";
import { verifyBuyer, verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import { currentUserId, ensureMarketplaceIndexes, sellerApplications } from "../marketplace.js";

export const sellerApplicationsRouter = Router();

sellerApplicationsRouter.use(verifyToken);

sellerApplicationsRouter.get(
  "/mine",
  asyncHandler(async (req, res) => {
    const application = await sellerApplications.findOne({ userId: currentUserId(req) });
    res.json({ application });
  }),
);

sellerApplicationsRouter.post(
  "/",
  verifyBuyer,
  asyncHandler(async (req, res) => {
    await ensureMarketplaceIndexes();
    const body: unknown = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new HttpError(400, "A seller application is required");
    }
    const input = body as Record<string, unknown>;
    const storeName = typeof input.storeName === "string" ? input.storeName.trim() : "";
    const storeDescription = typeof input.storeDescription === "string" ? input.storeDescription.trim() : "";
    if (!storeName || storeName.length > 100) throw new HttpError(400, "Store name must be 1-100 characters");
    if (!storeDescription || storeDescription.length > 2000) throw new HttpError(400, "Store description must be 1-2000 characters");

    const userId = currentUserId(req);
    const existing = await sellerApplications.findOne({ userId });
    if (existing?.status === "pending") throw new HttpError(409, "Your application is already pending");
    if (existing?.status === "approved") throw new HttpError(409, "Your seller application is already approved");

    const now = new Date();
    if (existing) {
      await sellerApplications.updateOne(
        { _id: existing._id, userId },
        { $set: { storeName, storeDescription, status: "pending", rejectionReason: null, createdAt: now, updatedAt: now } },
      );
    } else {
      await sellerApplications.insertOne({
        _id: new ObjectId(),
        userId,
        storeName,
        storeDescription,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
    }
    const application = await sellerApplications.findOne({ userId });
    res.status(201).json({ application });
  }),
);
