import test from "node:test";
import assert from "node:assert/strict";
import {isolatedResearchTarget} from "../worker/realtime/isolated-research-entry.mjs";

test("isolated workers require the development endpoint, branch and research-only login",()=>{
 const branch="br-flat-lake-ba71zj0y";
 const db="postgresql://sentinel_stream_worker:fixture@ep-twilight-tree-bazc7ne7-pooler.c-8.eu-central-1.aws.neon.tech/neondb?sslmode=require";
 assert.equal(isolatedResearchTarget({NEON_BRANCH_ID:branch,STREAM_DATABASE_URL:db}),true);
 for(const env of [
  {NEON_BRANCH_ID:"br-polished-butterfly-bamufqp4",STREAM_DATABASE_URL:db},
  {NEON_BRANCH_ID:branch,STREAM_DATABASE_URL:db.replace("sentinel_stream_worker","sentinel_demo_executor")},
  {NEON_BRANCH_ID:branch,STREAM_DATABASE_URL:db.replace("twilight-tree","primary-production")},
  {STREAM_DATABASE_URL:db}
 ])assert.equal(isolatedResearchTarget(env),false);
});
