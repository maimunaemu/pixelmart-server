import type { RequestHandler } from "express";
import { ObjectId } from "mongodb";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../config/auth.js";
import { mongoDb } from "../config/database.js";

export const verifyToken: RequestHandler = async (req, res, next) => {
  try {
    const result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!result) {
      res.status(401).json({ message: "Authentication required" });
      return;
    }

    if (!ObjectId.isValid(result.user.id)) {
      res.status(401).json({ message: "Invalid authenticated user" });
      return;
    }

    const user = await mongoDb.collection<{
      name: string;
      email: string;
      role?: string;
      status?: string;
      image?: string | null;
      phone?: string | null;
      bio?: string | null;
    } & { _id: ObjectId }>("users").findOne(
      { _id: new ObjectId(result.user.id) },
      { projection: { name: 1, email: 1, role: 1, status: 1, image: 1, phone: 1, bio: 1 } },
    );

    if (!user || user.status === "blocked") {
      res.status(403).json({ message: "This account is blocked" });
      return;
    }

    req.authUser = {
      id: String(user._id),
      email: user.email,
      name: user.name,
      image: user.image,
      role: user.role ?? "buyer",
      status: user.status ?? "active",
      phone: user.phone,
      bio: user.bio,
    };

    next();
  } catch (error) {
    next(error);
  }
};

function requireRole(role: "admin" | "seller" | "buyer"): RequestHandler {
  return (req, res, next) => {
    if (!req.authUser) {
      res.status(401).json({ message: "Authentication required" });
      return;
    }

    if (req.authUser.role !== role) {
      res.status(403).json({ message: "Insufficient permissions" });
      return;
    }

    next();
  };
}

export const verifyAdmin = requireRole("admin");
export const verifySeller = requireRole("seller");
export const verifyBuyer = requireRole("buyer");
