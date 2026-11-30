import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";

const DEFAULT_PORT = 3000;
const DEFAULT_DEV_SECRET = "etiquefacil-dev-secret";
/** Conta "Lucas Solano": a operação JZ Separação atacado / Soldim, acompanhada pelo globalview. */
const OPERATION_TENANT_ID = "6965ee24-6106-4d8e-a3a4-2273d51b2cd1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

loadDotenv({ path: path.resolve(__dirname, "../.env") });

export function buildRuntimeConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";
  const databaseUrl = env.DATABASE_URL || "";
  const sessionSecret = env.SESSION_SECRET || (isProduction ? "" : DEFAULT_DEV_SECRET);
  const blingClientId = env.BLING_CLIENT_ID || "";
  const blingClientSecret = env.BLING_CLIENT_SECRET || "";

  if (isProduction && !databaseUrl) {
    throw new Error("DATABASE_URL é obrigatório em produção.");
  }
  if (isProduction && sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET precisa ter pelo menos 32 caracteres em produção.");
  }

  return {
    port: Number(env.PORT || DEFAULT_PORT),
    nodeEnv,
    databaseUrl,
    sessionSecret,
    blingClientId,
    blingClientSecret,
    blingRedirectUri: env.BLING_REDIRECT_URI || "",
    downloadMode: env.DOWNLOAD_MODE || (isProduction ? "browser" : "local"),
    cookieSecure: env.COOKIE_SECURE === undefined ? isProduction : env.COOKIE_SECURE === "true",
    trustProxy: isProduction ? 1 : 0,
    globalviewUrl: env.GLOBALVIEW_URL || "",
    globalviewKey: env.GLOBALVIEW_INGEST_KEY || "",
    globalviewTenantIds: env.GLOBALVIEW_TENANT_IDS === undefined
      ? [OPERATION_TENANT_ID]
      : env.GLOBALVIEW_TENANT_IDS.split(",").map(id => id.trim()).filter(Boolean)
  };
}
