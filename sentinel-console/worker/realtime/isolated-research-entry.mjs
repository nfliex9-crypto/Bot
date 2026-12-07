// Deployment guard. This entry wrapper is only bundled for the isolated Neon branch.
const BRANCH="br-flat-lake-ba71zj0y";
const HOST=/^ep-twilight-tree-bazc7ne7(?:-pooler)?\.c-8\.eu-central-1\.aws\.neon\.tech$/;

export function isolatedResearchTarget(env){
 try{
  const url=new URL(env.STREAM_DATABASE_URL);
  return env.NEON_BRANCH_ID===BRANCH&&url.protocol==="postgresql:"&&
   url.username==="sentinel_stream_worker"&&HOST.test(url.hostname)&&url.pathname==="/neondb";
 }catch{return false;}
}
export function isolatedResearchEntry(handler){
 return {async fetch(request){
  if(!isolatedResearchTarget(process.env)){
   return Response.json({status:"ISOLATED_RESEARCH_TARGET_REQUIRED",execution_enabled:false},{status:503});
  }
  return handler.fetch(request);
 }};
}
