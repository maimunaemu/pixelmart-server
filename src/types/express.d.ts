import "express-serve-static-core";

declare module "express-serve-static-core" {
  interface Request {
    authUser?: {
      id: string;
      email: string;
      name: string;
      image?: string | null;
      role: string;
      status: string;
      phone?: string | null;
      bio?: string | null;
    };
  }
}
