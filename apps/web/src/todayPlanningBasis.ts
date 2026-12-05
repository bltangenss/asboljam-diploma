import {type Context,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';

const id=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=256;
const natural=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
type Reason='no_forecast'|'plan_changed'|'plan_unverified';
type Basis={reason:Reason|null;selected:boolean;version:number|null;name:string|null;productionId:string|null;
 portions:number|null;forecast:Row|null;purchase:Row|null;inspectPurchase:string|null};

export function todayPlanningBasis(d:Row,c:Context,target:string):Basis{
 const unavailable:Basis={reason:'plan_unverified',selected:false,version:null,name:null,productionId:null,
  portions:null,forecast:null,purchase:null,inspectPurchase:null};
 const ctx=c.dataContext,b=d.planning_basis;
 if(!ctx||!target||!b||b.target_date!==target||ctx.branch_id!==c.branch||d.branch_id!==c.branch||
  d.data_origin!==ctx.data_origin||d.usage_mode!==ctx.usage_mode||!b.public_context||
  b.public_context.organization_id!==c.user.organization_id||b.public_context.branch_id!==c.branch||
  !matchesWorkspaceSource(b.public_context,c))return unavailable;
 const selected=id(b.selection_id)&&natural(b.selection_version)&&b.selection_version>0;
 if(!selected&&(b.selection_id!==null||b.selection_version!==null))return unavailable;
 const selection={selected,version:selected?b.selection_version:null,name:selected&&id(b.plan_name)?b.plan_name:null};
 if(b.demand_basis==='unavailable'){
  if(b.forecast!==null||b.purchase!==null||b.planned_portions!==null)return unavailable;
  if(!selected&&(b.production_plan_id!==null||b.plan_name!==null))return unavailable;
  if(b.reason==='no_forecast'&&!selected&&b.plan_freshness==='unknown')return {...unavailable,reason:'no_forecast'};
  if(b.reason==='plan_changed'&&b.plan_freshness==='changed'&&(!selected||id(b.production_plan_id)))return {...unavailable,...selection,reason:'plan_changed'};
  return {...unavailable,selected,version:selection.version};
 }
 const manual=b.demand_basis==='production_plan';
 if(b.plan_freshness!=='unchanged'||b.reason!==null||
  (manual?(!selected||!id(b.production_plan_id)||!natural(b.planned_portions)):
    b.demand_basis!=='forecast'||selected||b.production_plan_id!==null||b.plan_name!==null||b.planned_portions!==null))return unavailable;
 function scoped(doc:Row|null){
  const source=doc?.execution_context;
  return !!doc&&id(doc.id)&&doc.branch_id===c.branch&&doc.target_date===target&&
   doc.data_origin===ctx!.data_origin&&doc.usage_mode===ctx!.usage_mode&&source&&matchesWorkspaceSource(source,c)&&
   source.organization_id===c.user.organization_id&&source.branch_id===c.branch&&source.origin===c.forecastOrigin&&
   source.target_date===target&&source.timezone===ctx!.timezone&&source.currency===ctx!.currency;
 }
 const forecast=b.forecast,plan=b.purchase;
 if(!scoped(forecast)||forecast.input_freshness!=='unchanged')return unavailable;
 if(plan!==null){
  if(!scoped(plan)||plan.forecast_id!==forecast.id||!['ready','approved','rejected'].includes(plan.status)||
   !['unchanged','changed','unknown'].includes(plan.input_freshness))return unavailable;
  const evidence=plan.production_plan_evidence;
  if(manual?plan.demand_basis!=='production_plan'||plan.production_plan_id!==b.production_plan_id||!scoped(evidence)||
    evidence.id!==b.production_plan_id||evidence.basis!=='manual_portions'||evidence.forecast_id!==forecast.id:
    plan.demand_basis!=null||plan.production_plan_id!=null||evidence!=null)
   return {...unavailable,...selection,inspectPurchase:plan.id};
 }
 return {reason:null,...selection,productionId:manual?b.production_plan_id:null,portions:b.planned_portions,forecast,purchase:plan,inspectPurchase:null};
}
