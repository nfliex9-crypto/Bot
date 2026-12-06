// Read-only cutover audit. No broker writes and no automatic intent migration.
import {verifiedDemoIdentity} from "./meta-demo-execution-core.mjs";
const tag=x=>typeof x?.comment==="string"&&/^(SG2-|SMD-|STC-|SV12)/.test(x.comment);
export function auditBook(binding,roster,account,orders,history,legacyCount,previousCount){
 if(!verifiedDemoIdentity(binding,roster,account))return {status:"DEMO_IDENTITY_UNVERIFIED",flat:false,execution_enabled:false};
 const pending=Array.isArray(orders)?orders:orders?.orders,closed=Array.isArray(history)?history:history?.trades;
 if(!Array.isArray(pending)||!Array.isArray(closed)||orders?.truncated===true||history?.truncated===true||orders?.complete===false||history?.complete===false)return {status:"BROKER_BOOK_UNVERIFIED",flat:false,execution_enabled:false};
 if(!Number.isSafeInteger(legacyCount)||legacyCount<0||!Number.isSafeInteger(previousCount)||previousCount<0)return {status:"LEGACY_LEDGER_UNVERIFIED",flat:false,execution_enabled:false};
 const counts={positions:account.positions.length,pending:pending.length,history_rows:closed.length,bot_positions:account.positions.filter(tag).length,bot_pending:pending.filter(tag).length,legacy_intents:legacyCount,previous_executor_intents:previousCount};
 if(legacyCount||previousCount)return {status:"LEGACY_INTENT_REVIEW_REQUIRED",flat:false,...counts,execution_enabled:false};
 // At cutover, no positions or orders of any kind are moved, cancelled or closed.
 return {status:counts.positions||counts.pending?"BROKER_NOT_FLAT":"CUTOVER_BOOK_FLAT",flat:!counts.positions&&!counts.pending,...counts,execution_enabled:false};
}
export async function inspectCutover(sql,binding,read){
 const [roster,account,orders,history,legacy,previous]=await Promise.all([
 read.roster(),read.account(),read.orders(),read.history(),
 sql("SELECT sentinel_gateway_v2.legacy_intent_count($1) AS n",[binding.provider_id]),
 sql("SELECT count(*)::int AS n FROM sentinel_demo_exec.intents",[])
 ]);
 const report=auditBook(binding,roster,account,orders,history,Number(legacy[0]?.n??NaN),Number(previous[0]?.n??NaN));
 return {report,roster,account,orders,history};
}
