export type ReceiptLine={ingredient_id:string;lot_id:string;unit:string;expiry_date:string;quantity:string;unit_cost_kzt?:string};
type Field=keyof ReceiptLine;
export const maxReceiptLines=500;
export const paidPrice=/^\d{1,12}(?:[.,]\d{1,2})?$/;
export const receiptFields:Field[]=['ingredient_id','lot_id','unit','expiry_date','quantity','unit_cost_kzt'];
export const receiptHeaders:Record<Field,[string,string]>={
 ingredient_id:['Ингредиент коды','Код ингредиента'],lot_id:['Партия коды','Код партии'],
 unit:['Өлшем бірлігі','Единица измерения'],expiry_date:['Жарамдылық мерзімі','Срок годности'],
 quantity:['Қабылданған мөлшер','Принятое количество'],unit_cost_kzt:['Бірлік бағасы, ₸','Цена за единицу, ₸'],
};
const aliases=new Map<string,Field>();
for(const field of receiptFields)for(const name of [field,...receiptHeaders[field]])aliases.set(name.toLowerCase(),field);
type Reason='columns'|'shape'|'ingredient'|'lot'|'unit'|'date'|'quantity'|'price'|'duplicate'|'limit'|'empty';
export type ReceiptTableResult={lines:ReceiptLine[];errors:{row:number;reason:Reason}[];errorCount:number};

export function isBlankReceiptLine(line:ReceiptLine){return receiptFields.every(field=>!line[field])}

function expiry(value:string){
 const local=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
 const iso=local?[local[3],local[2],local[1]].join('-'):value;
 if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(iso))return null;
 const stamp=Date.parse(iso+'T00:00:00Z');
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===iso?iso:null;
}

export function positiveReceiptQuantity(value:string){
 if(value.length>32||!/^\d+(?:[.,]\d{1,9})?$/.test(value)||!/[1-9]/.test(value))return null;
 const normalized=value.replace(',','.'),[whole,fraction='']=normalized.split('.');
 const units=BigInt(whole);
 return units>1000000000000n||(units===1000000000000n&&/[1-9]/.test(fraction))?null:normalized;
}

function numericCell(value:string){
 const text=value.trim();
 return /^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?$/.test(text)?text.replace(/[ \u00a0\u202f]/g,''):text;
}

export function parseReceiptTable(text:string,catalog:ReadonlyMap<string,string>,existing:ReceiptLine[],businessDate:string):ReceiptTableResult{
 const lines:ReceiptLine[]=[],errors:ReceiptTableResult['errors']=[];
 let errorCount=0;
 function issue(row:number,reason:Reason){errorCount++;if(errors.length<5)errors.push({row,reason})}
 const result=()=>({lines:errorCount?[]:lines,errors,errorCount});
 const maxBytes=256*1024;
 if(text.length>maxBytes||new TextEncoder().encode(text).byteLength>maxBytes){issue(1,'limit');return result()}
 const records=text.replace(/^\ufeff/,'').split(/\r\n|\r|\n/);
 while(records.length&&!records[records.length-1].trim())records.pop();
 const count=records.length-1;
 const occupied=existing.filter(line=>!isBlankReceiptLine(line));
 if(count<1){issue(1,'empty');return result()}
 if(occupied.length+count>maxReceiptLines){issue(1,'limit');return result()}
 const headers=records[0].split('\t').map(name=>aliases.get(name.trim().toLowerCase()));
 if(headers.some(field=>!field)||new Set(headers).size!==headers.length||receiptFields.slice(0,5).some(field=>!headers.includes(field))){
  issue(1,'columns');return result();
 }
 const seen=new Set(occupied.filter(line=>line.ingredient_id&&line.lot_id).map(line=>JSON.stringify([line.ingredient_id,line.lot_id])));
 for(let i=1;i<records.length;i++){
  const row=i+1,cells=records[i].split('\t');
  if(cells.length!==headers.length){issue(row,'shape');continue}
  const values=Object.fromEntries(headers.map((field,index)=>[field,cells[index]])) as Record<Field,string>;
  const {ingredient_id,lot_id}=values;
  const rawUnit=values.unit.trim(),unit=rawUnit==='кг'?'kg':rawUnit==='л'?'L':rawUnit;
  const date=expiry(values.expiry_date.trim()),quantity=positiveReceiptQuantity(numericCell(values.quantity));
  const price=numericCell(values.unit_cost_kzt??'');
  const key=JSON.stringify([ingredient_id,lot_id]);
  const before=errorCount;
  if(!catalog.has(ingredient_id))issue(row,'ingredient');
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(lot_id))issue(row,'lot');
  if(!['kg','L'].includes(unit)||catalog.has(ingredient_id)&&catalog.get(ingredient_id)!==unit)issue(row,'unit');
  if(!date||date<businessDate)issue(row,'date');
  if(quantity==null)issue(row,'quantity');
  if(price&&!paidPrice.test(price))issue(row,'price');
  if(seen.has(key))issue(row,'duplicate');
  seen.add(key);
  if(before===errorCount)lines.push({ingredient_id,lot_id,unit,expiry_date:date!,quantity:quantity!,
   ...(price?{unit_cost_kzt:price.replace(',','.')}: {})});
 }
 return result();
}
