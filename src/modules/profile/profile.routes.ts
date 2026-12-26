import { Router, type Request, type Response } from "express";
import { ObjectId, type Document } from "mongodb";
import { mongoDb } from "../../config/database.js";
import { verifyToken } from "../../middlewares/auth.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { HttpError } from "../../utils/http-error.js";

export const profileRouter = Router();
interface UserDocument extends Document {
  _id: ObjectId;
  name: string;
  email: string;
  image?: string | null;
  phone?: string | null;
  bio?: string | null;
  role?: string;
  status?: string;
}

const users = mongoDb.collection<UserDocument>("users");

function getCurrentUser(req: Request) {
  if (!req.authUser) {
    throw new HttpError(401, "Authentication required");
  }

  return req.authUser;
}

function serializeProfile(user: UserDocument) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    image: user.image ?? null,
    phone: user.phone ?? null,
    bio: user.bio ?? null,
    role: user.role ?? "buyer",
    status: user.status ?? "active",
  };
}

function sendProfile(user: UserDocument, res: Response) {
  res.status(200).json({ user: serializeProfile(user) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

profileRouter.use(verifyToken);

profileRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const currentUser = getCurrentUser(req);
    const user = await users.findOne({ _id: new ObjectId(currentUser.id) });

    if (!user) {
      throw new HttpError(404, "User profile not found");
    }

    sendProfile(user, res);
  }),
);

profileRouter.patch(
  "/",
  asyncHandler(async (req, res) => {
    const currentUser = getCurrentUser(req);
    const userId = new ObjectId(currentUser.id);
    const body: unknown = req.body;

    if (!isRecord(body)) {
      throw new HttpError(400, "A profile object is required");
    }

    const input = body;

    if ("role" in input || "status" in input) {
      throw new HttpError(400, "Role and account status cannot be changed");
    }

    const allowedFields = new Set(["name", "image", "phone", "bio"]);
    if (Object.keys(input).some((field) => !allowedFields.has(field))) {
      throw new HttpError(400, "Unsupported profile field");
    }

    const updates: Record<string, string | null> = {};

    if ("name" in input) {
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new HttpError(400, "Name must be a non-empty string");
      }
      if (input.name.trim().length > 100) {
        throw new HttpError(400, "Name cannot exceed 100 characters");
      }
      updates.name = input.name.trim();
    }

    for (const field of ["image", "phone", "bio"] as const) {
      if (!(field in input)) {
        continue;
      }

      const value = input[field];
      if (value !== null && typeof value !== "string") {
        throw new HttpError(400, `${field} must be a string or null`);
      }

      const maxLength = field === "bio" ? 500 : field === "phone" ? 32 : 2048;
      if (typeof value === "string" && value.length > maxLength) {
        throw new HttpError(400, `${field} cannot exceed ${maxLength} characters`);
      }

      updates[field] = typeof value === "string" ? value.trim() : null;
    }

    if (Object.keys(updates).length === 0) {
      throw new HttpError(400, "At least one profile field is required");
    }

    const result = await users.updateOne(
      { _id: userId },
      { $set: updates },
    );

    if (result.matchedCount === 0) {
      throw new HttpError(404, "User profile not found");
    }

    const user = await users.findOne({ _id: userId });

    if (!user) {
      throw new HttpError(404, "User profile not found");
    }

    sendProfile(user, res);
  }),
);
