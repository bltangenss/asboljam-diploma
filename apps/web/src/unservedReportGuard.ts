import {shiftDate,type Context,type Row} from './shared';
import {matchesWorkspaceSource} from './workspaceSource';
import {clockMinutes} from './servingTime';

const whole=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;

export function checkedUnservedReport(report:Row|null,c:Context,from:string,to:string,cursor:number,limit:number,
 filter?:{mealId:string;beforePlanDate:string}){
 if(!report||report.branch_id!==c.branch||report.date_from!==from||report.date_to!==to||!matchesWorkspaceSource(report,c)
    ||(report.meal_id??null)!==(filter?.mealId??null)||(report.before_plan_date??null)!==(filter?.beforePlanDate??null)
    ||report.cursor!==cursor||report.limit!==limit||!whole(report.total_meals)||!Array.isArray(report.meals)
    ||(filter&&report.total_meals>1)||report.meals.length!==Math.max(0,Math.min(limit,report.total_meals-cursor))
    ||report.next_cursor!==(cursor+limit<report.total_meals?cursor+limit:null))return false;
 const cv=report.coverage,t=report.totals;
 const span=(Date.parse(to)-Date.parse(from))/86400000+1;
 if(!cv||!t||span<1||span>93||cv.calendar_days!==span
    ||!['closed_service_days','closed_without_service_days','draft_days','missing_days','excluded_closed_days','distinct_stockout_days'].every(k=>whole(cv[k]))
    ||cv.closed_service_days+cv.closed_without_service_days+cv.draft_days+cv.missing_days+cv.excluded_closed_days!==span
    ||cv.distinct_stockout_days>cv.closed_service_days||!whole(t.cases)||!whole(t.counted_cases)||!whole(t.unknown_cases)
    ||!whole(t.zero_cases)||t.zero_cases>t.counted_cases
    ||t.cases!==t.counted_cases+t.unknown_cases||cv.distinct_stockout_days>t.cases||report.total_meals>t.cases
    ||(t.counted_cases===0?t.unserved_from_counted!==null:!whole(t.unserved_from_counted)
      ||t.unserved_from_counted<t.counted_cases-t.zero_cases
      ||t.unserved_from_counted>(t.counted_cases-t.zero_cases)*1_000_000_000))return false;
 let listed=0,known=0,zeros=0,subtotal=0;
 const mealIds=new Set<string>(),days=new Set<string>();
 for(const row of report.meals){
  if(!row||typeof row.meal_id!=='string'||!row.meal_id||mealIds.has(row.meal_id)||!Array.isArray(row.observations)
     ||!row.observations.length||row.stockout_days!==row.observations.length||row.stockout_days>cv.distinct_stockout_days)return false;
  if(filter&&row.meal_id!==filter.mealId)return false;
  mealIds.add(row.meal_id);
  const dates=new Set<string>();
  let counted=0,zeroCases=0,sum=0;
  for(const obs of row.observations){
   const d=obs?.business_date,q=obs?.unserved_portions;
   if(typeof d!=='string'||shiftDate(d,0)!==d||d<from||d>to||dates.has(d)||!whole(obs.closure_version)||obs.closure_version<1
      ||(obs.units_sold!=null&&(!whole(obs.units_sold)||obs.units_sold>1_000_000_000))
      ||(q!==null&&(!whole(q)||q>1_000_000_000)))return false;
   const start=clockMinutes(obs.stockout_time),end=clockMinutes(obs.replenished_time);
   if((obs.stockout_time!=null&&start===null)||(obs.replenished_time!=null&&end===null))return false;
   const duration=start!==null&&end!==null&&end>=start?end-start:null;
   if((obs.recorded_interval_minutes??null)!==duration)return false;
   dates.add(d);days.add(d);
   if(q!==null){counted++;sum+=q;if(q===0)zeroCases++}
  }
  if(counted!==row.counted_cases||row.zero_cases!==zeroCases||row.unknown_cases!==dates.size-counted||row.unserved_from_counted!==(counted?sum:null))return false;
  listed+=dates.size;known+=counted;zeros+=zeroCases;subtotal+=sum;
 }
 if(!cursor&&report.meals.length===report.total_meals){
  return t.cases===listed&&t.counted_cases===known&&t.zero_cases===zeros&&days.size===cv.distinct_stockout_days&&t.unserved_from_counted===(known?subtotal:null);
 }
 return listed<=t.cases&&known<=t.counted_cases&&zeros<=t.zero_cases&&known-zeros<=t.counted_cases-t.zero_cases
    &&listed-known<=t.unknown_cases&&subtotal<=(t.unserved_from_counted??0)&&days.size<=cv.distinct_stockout_days;
}
