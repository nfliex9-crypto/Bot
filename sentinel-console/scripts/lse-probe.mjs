import {collectLse} from "../worker/realtime/lse-data.mjs";
const result=await collectLse();
console.log(JSON.stringify(result,null,2));
if(result.status!=="LSE_RESEARCH_PREVIEWS_READY")process.exitCode=1;
