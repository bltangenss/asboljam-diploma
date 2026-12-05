import type {Context} from './shared';

export type CookingStage='waiting'|'in_progress'|'ready';
export type CookingPlanFreshness='unchanged'|'changed'|'unknown';
export type CookingBlock='no_working_plan'|'outside_business_day'|'day_closed'|'plan_changed'|'read_only';
export type CookingDish={meal_id:string;meal_name:string;planned_portions:number;state:CookingStage;revision:number;actor_id:string|null;recorded_at:string|null};
export type CookingPrevious=CookingDish & {selection_id:string;selection_version:number;production_plan_id:string};
export type CookingSelection={id:string;version:number;production_plan_id:string;plan_name:string};
export type CookingBoard={branch_id:string;target_date:string;business_today:string;data_origin:string;usage_mode:string;timezone:string;selection:CookingSelection|null;
 write_allowed:boolean;blocked_reason:CookingBlock|null;plan_freshness?:CookingPlanFreshness;rows:CookingDish[];previous_rows:CookingPrevious[]};
export const cookingStages:Record<CookingStage,[string,string]>={waiting:['Кезекте','Ожидает'],in_progress:['Дайындалып жатыр','В работе'],ready:['Дайын','Готово']};
export const cookingBlocks:Record<CookingBlock,[string,string]>={
 no_working_plan:['Бұл күнге жұмыс жоспары таңдалмаған.','На этот день ещё не выбран рабочий план.'],
 outside_business_day:['Күйді тек ағымдағы жұмыс күнінде өзгертуге болады.','Менять статус можно только в текущий рабочий день.'],
 day_closed:['Ауысым жабылды. Белгілерді көруге болады.','Смена закрыта. Отметки доступны для просмотра.'],
 plan_changed:['Жұмыс жоспарының негізі өзгерді. Дайындау жоспарын қайта тексеріңіз.','Основание рабочего плана изменилось. Проверьте план приготовления.'],
 read_only:['Күйді басқарушы немесе әкімші өзгертеді.','Менять статусы могут управляющий и администратор.'],
};
const text=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0;
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
export const validCookingTimestamp=(value:unknown):value is string=>text(value)&&Number.isFinite(Date.parse(value));
export function validCookingDay(value:unknown):value is string{
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
 const time=Date.parse(value+'T00:00:00Z');
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
function validDish(row:CookingDish){
 return row&&text(row.meal_id)&&text(row.meal_name)&&positive(row.planned_portions)&&row.planned_portions<=1e9&&
  Object.hasOwn(cookingStages,row.state)&&(row.revision===0?row.state==='waiting'&&row.actor_id===null&&row.recorded_at===null:
  positive(row.revision)&&text(row.actor_id)&&validCookingTimestamp(row.recorded_at));
}
export function validCookingBoard(value:unknown,c:Context,day:string):value is CookingBoard{
 if(typeof value!=='object'||value===null)return false;
 const board=value as CookingBoard;
 if(!board||board.branch_id!==c.branch||board.target_date!==day||!validCookingDay(board.business_today)||board.data_origin!==c.dataContext?.data_origin||
    board.usage_mode!==c.dataContext?.usage_mode||board.timezone!==(c.dataContext?.timezone||'UTC')||
    typeof board.write_allowed!=='boolean'||!(board.blocked_reason===null||Object.hasOwn(cookingBlocks,board.blocked_reason))||
    board.write_allowed!==(board.blocked_reason===null)||!Array.isArray(board.rows)||!Array.isArray(board.previous_rows))return false;
 if(board.plan_freshness!==undefined&&!['unchanged','changed','unknown'].includes(board.plan_freshness))return false;
 if(board.write_allowed&&board.plan_freshness!==undefined&&board.plan_freshness!=='unchanged')return false;
 const selection=board.selection;
 if(!selection)return selection===null&&board.blocked_reason==='no_working_plan'&&!board.write_allowed&&board.rows.length===0&&board.previous_rows.length===0;
 if(!text(selection.id)||!text(selection.production_plan_id)||!text(selection.plan_name)||!positive(selection.version))return false;
 if(board.blocked_reason==='no_working_plan'||(board.blocked_reason==='outside_business_day')!==(board.business_today!==day))return false;
 if(board.write_allowed&&!['admin','manager'].includes(c.user.role))return false;
 return board.rows.every(validDish)&&new Set(board.rows.map(row=>row.meal_id)).size===board.rows.length&&
  board.previous_rows.every(row=>validDish(row)&&row.state!=='waiting'&&text(row.selection_id)&&row.selection_id!==selection.id&&
    text(row.production_plan_id)&&positive(row.selection_version)&&row.selection_version<selection.version)&&
  new Set(board.previous_rows.map(row=>JSON.stringify([row.selection_id,row.meal_id]))).size===board.previous_rows.length;
}
