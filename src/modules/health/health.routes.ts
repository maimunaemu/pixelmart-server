import { Router } from "express";
import { connectToDatabase } from "../../config/database.js";
import { asyncHandler } from "../../utils/async-handler.js";

export const healthRouter = Router();

healthRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const database = await connectToDatabase();
    await database.command({ ping: 1 });
    res.status(200).json({ status: "ok" });
  }),
);
