import { Router } from "express";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";
import { parseObjectId, positiveInteger, products, users } from "../marketplace.js";

export const sellersRouter = Router();

sellersRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const sellerId = parseObjectId(req.params.id, "seller id");
    const seller = await users.findOne(
      { _id: sellerId, role: "seller", status: { $ne: "blocked" } },
      { projection: { name: 1, image: 1, bio: 1, createdAt: 1 } },
    );
    if (!seller) throw new HttpError(404, "Seller not found");

    const page = positiveInteger(req.query.page, 1, 100000);
    const limit = positiveInteger(req.query.limit, 12, 100);
    const filter = { sellerId: String(sellerId), status: "approved" as const };
    const [items, total] = await Promise.all([
      products.find(filter)
        .project({ fileId: 0, fileName: 0, demoSeedKey: 0 })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray(),
      products.countDocuments(filter),
    ]);
    res.json({
      seller,
      products: items,
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  }),
);
