import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { mongoClient, mongoDb } from "./database.js";

const authSecret = process.env.BETTER_AUTH_SECRET;

if (!authSecret || authSecret.length < 32) {
  throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
}

const clientUrl = process.env.CLIENT_URL ?? "http://localhost:3000";
const authBaseUrl = process.env.BETTER_AUTH_URL ?? clientUrl;
const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
const googleCredentials =
  googleClientId &&
  googleClientSecret &&
  !googleClientId.startsWith("replace-") &&
  !googleClientSecret.startsWith("replace-")
    ? { clientId: googleClientId, clientSecret: googleClientSecret }
    : undefined;

export const auth = betterAuth({
  appName: "PixelMart",
  baseURL: authBaseUrl,
  secret: authSecret,
  trustedOrigins: [clientUrl],
  database: mongodbAdapter(mongoDb, {
    client: mongoClient,
    transaction: false,
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 6,
    maxPasswordLength: 128,
  },
  ...(googleCredentials
    ? {
        socialProviders: {
          google: googleCredentials,
        },
      }
    : {}),
  user: {
    modelName: "users",
    additionalFields: {
      role: {
        type: "string",
        required: false,
        defaultValue: "buyer",
        input: false,
      },
      status: {
        type: "string",
        required: false,
        defaultValue: "active",
        input: false,
      },
      phone: {
        type: "string",
        required: false,
      },
      bio: {
        type: "string",
        required: false,
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (context) => {
      if (context.path !== "/sign-up/email") {
        return;
      }

      const password = context.body?.password;

      if (
        typeof password !== "string" ||
        password.length < 6 ||
        !/[A-Z]/.test(password) ||
        !/[a-z]/.test(password)
      ) {
        throw new APIError("BAD_REQUEST", {
          message:
            "Password must be at least 6 characters and contain uppercase and lowercase letters.",
        });
      }
    }),
  },
});
