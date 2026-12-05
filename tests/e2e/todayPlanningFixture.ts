// Generated planning documents for browser fixtures. Server selection is exercised separately.
type Doc=Record<string,any>;
export function planningFixture(ctx:Doc,org:string,forecast:Doc|null,purchase:Doc|null=null,production:Doc|null=null){
 const target=ctx.target_date,branch=ctx.branch_id;
 const publicContext={organization_id:org,branch_id:branch,data_origin:ctx.data_origin,usage_mode:ctx.usage_mode,source:ctx.source};
 const execution={...publicContext,origin:ctx.forecast_origin,target_date:target,currency:ctx.currency,timezone:ctx.timezone};
 const scope={branch_id:branch,data_origin:ctx.data_origin,usage_mode:ctx.usage_mode,execution_context:execution};
 const base={target_date:target,public_context:publicContext,selection_id:production?'chosen':null,
  selection_version:production?1:null,production_plan_id:production?.id??null,plan_name:production?.name??null};
 if(!forecast||forecast.target_date!==target||forecast.input_freshness!=='unchanged'){
  const changed=forecast?.target_date===target&&forecast?.input_freshness==='changed';
  return {...base,demand_basis:'unavailable',reason:changed?'plan_changed':'no_forecast',plan_freshness:changed?'changed':'unknown',
   forecast:null,purchase:null,planned_portions:null};
 }
 const evidence=purchase?.production_plan_evidence;
 return {...base,demand_basis:production?'production_plan':'forecast',reason:null,plan_freshness:'unchanged',
  planned_portions:production?production.portions.reduce((sum:number,row:Doc)=>sum+row.portions,0):null,
  forecast:{...scope,...forecast},purchase:purchase?{...scope,...purchase,...(evidence?{production_plan_evidence:{...scope,...evidence}}:{})}:null};
}
