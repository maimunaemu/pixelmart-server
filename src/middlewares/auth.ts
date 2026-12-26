import type { RequestHandler } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../config/auth.js";

export const verifyToken: RequestHandler = async (req, res, next) => {
  try {
    const result = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!result) {
      res.status(401).json({ message: "Authentication required" });
      return;
    }

    if (result.user.status === "blocked") {
      res.status(403).json({ message: "This account is blocked" });
      return;
    }

    req.authUser = {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      image: result.user.image,
      role: result.user.role ?? "buyer",
      status: result.user.status ?? "active",
      phone: result.user.phone,
      bio: result.user.bio,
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
