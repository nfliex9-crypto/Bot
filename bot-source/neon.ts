// Proposed Neon CLI declaration. Do not apply over existing functions without reviewing deployment plan.
import { defineConfig } from "@neon/config/v1";
export default defineConfig({functions:{sentineldatahub:{source:"./sentinel-console/worker/realtime/datahub-daily.mjs"},sentinelmetaforex:{source:"./sentinel-console/worker/realtime/meta-forex-minute.mjs"}}});
