import {api,type Context,type Row} from './shared';
import {catalogId} from './manualImport';

type Kind='ingredients'|'suppliers';
export async function supplierCatalog(kind:Kind,c:Context,signal:AbortSignal){
 const rows:Row[]=[],ids=new Set<string>(),origin=c.dataContext?.data_origin;
 let total:number|undefined;
 for(;;){
  const params=new URLSearchParams({branch_id:c.branch,limit:'200',cursor:String(rows.length)});
  const page=await api.request<Row>('/'+kind+'?'+params,{signal});
  if(page.data_origin!==origin||page.usage_mode!==c.dataContext?.usage_mode||!Number.isSafeInteger(page.total)||
   page.total<0||total!==undefined&&page.total!==total||!Array.isArray(page.items)||page.items.length>200)throw new Error('Incomplete supplier catalog');
  total=page.total;
  for(const item of page.items){
   const id=item?.[kind==='suppliers'?'supplier_id':'ingredient_id'],title=item?.[kind==='suppliers'?'supplier_name':'ingredient_name'];
   if(typeof id!=='string'||!catalogId.test(id)||ids.has(id)||typeof title!=='string'||!title.trim()||item.data_origin!==origin)throw new Error('Invalid catalog row');
   if(kind==='ingredients'&&!['kg','L'].includes(item.unit))throw new Error('Invalid ingredient unit');
   if(kind==='suppliers'&&(!Number.isSafeInteger(item.lead_time_days)||item.lead_time_days<0||item.lead_time_days>1e9||
    !Array.isArray(item.offers)||!item.offers.every((offer:Row)=>offer?.supplier_id===id&&offer.data_origin===origin&&
     typeof offer.ingredient_id==='string'&&catalogId.test(offer.ingredient_id))))throw new Error('Invalid supplier');
   ids.add(id);rows.push(item);
  }
  if(rows.length>page.total)throw new Error('Changed catalog');
  if(page.next_cursor===null&&rows.length===page.total)return rows;
  if(!page.items.length||page.next_cursor!==String(rows.length)||rows.length>=page.total)throw new Error('Invalid catalog cursor');
 }
}
