import { Router } from "express";
import { categories, ensureMarketplaceIndexes } from "../marketplace.js";
import { asyncHandler } from "../../utils/async-handler.js";

export const categoriesRouter = Router();

categoriesRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    await ensureMarketplaceIndexes();
    const result = await categories.find({ isActive: true })
      .project({ name: 1, slug: 1, description: 1 })
      .sort({ name: 1 })
      .toArray();
    res.json({ categories: result });
  }),
);
