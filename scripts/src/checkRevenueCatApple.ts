import * as sdk from "@replit/revenuecat-sdk";
import { getUncachableRevenueCatClient } from "./revenueCatClient";

const projectId = process.env.REVENUECAT_PROJECT_ID!;
const appleAppId = "app7b76fda878";
const client = await getUncachableRevenueCatClient();

console.log("=== APPLE APP DETAIL ===");
const app = await sdk.getApp({ client, path: { project_id: projectId, app_id: appleAppId } });
console.log(JSON.stringify(app.data ?? app.error, null, 2));

console.log("\n=== APPLE STOREKIT CONFIG ===");
const skc = await sdk.getAppStorekitConfig({ client, path: { project_id: projectId, app_id: appleAppId } });
console.log(JSON.stringify(skc.data ?? skc.error, null, 2));

console.log("\n=== APPLE PUBLIC API KEYS ===");
const keys = await sdk.listAppPublicApiKeys({ client, path: { project_id: projectId, app_id: appleAppId } });
const safe = JSON.parse(JSON.stringify(keys.data ?? keys.error, (k, v) =>
  (typeof v === "string" && k.toLowerCase().includes("key") && v.length > 10) ? `${v.slice(0,8)}…(${v.length} chars)` : v));
console.log(JSON.stringify(safe, null, 2));

console.log("\n=== PRODUCT STORE STATE (premium_monthly) ===");
const state = await sdk.getProductStoreState({ client, path: { project_id: projectId, product_id: "prod38566636b7" } });
console.log(JSON.stringify(state.data ?? state.error, null, 2));

console.log("\n=== PACKAGES IN OFFERING ===");
const pkgs = await sdk.listPackages({ client, path: { project_id: projectId, offering_id: "ofrngb4e97d9e29" } });
console.log(JSON.stringify(pkgs.data ?? pkgs.error, null, 2));

console.log("\n=== ENTITLEMENT -> PRODUCTS ===");
const entProds = await sdk.getProductsFromEntitlement({ client, path: { project_id: projectId, entitlement_id: "entlc71e6ba9fb" } });
console.log(JSON.stringify(entProds.data ?? entProds.error, null, 2));
