import type {Row} from './shared';

/** A purchase detail may only describe its own saved cooking variant. */
export function procurementProductionEvidence(purchase:Row, requestedId:string|undefined, branch:string){
 const result=purchase.result||purchase;
 const evidence=result.production_plan_evidence;
 if(!requestedId||purchase.id!==requestedId||purchase.branch_id!==branch||result.demand_basis!=='production_plan'
    ||typeof result.production_plan_id!=='string'||!result.production_plan_id||evidence?.id!==result.production_plan_id
    ||typeof purchase.forecast_id!=='string'||!purchase.forecast_id||evidence.forecast_id!==purchase.forecast_id
    ||typeof result.target_date!=='string'||!result.target_date||evidence.target_date!==result.target_date
    ||evidence.branch_id!==branch)return null;
 return evidence as Row;
}
