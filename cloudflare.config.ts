import { bindings, defineConfig, defineWorker } from "cf/config";

const origin = process.env.MINA_STAGING_ORIGIN;
const databaseId = process.env.MINA_STAGING_DATABASE_ID;
export default defineConfig({
  worker: defineWorker({
    name: "mina-caregiver-staging",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-12-17",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      BASE_URL: bindings.text(origin ?? "http://localhost:8787"),
      ALLOW_DCR: bindings.text(process.env.MINA_ALLOW_DCR === "true" ? "true" : "false"),
      MCP_API_ORIGIN: bindings.text(process.env.MINA_MCP_API_ORIGIN ?? ""),
      MCP_PUBLIC_ORIGIN: bindings.text(process.env.MINA_MCP_PUBLIC_ORIGIN ?? ""),
      ALLOWED_MCP_CALLBACKS: bindings.text(process.env.MINA_ALLOWED_MCP_CALLBACKS ?? ""),
      DB: bindings.d1({ name: "mina-caregiver-staging", ...(databaseId ? { id: databaseId } : {}) }),
    },
  }),
});
