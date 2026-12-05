// Physical amounts use nine decimal places. Multiplying by invoice prices in
// hundredths of a tenge yields eleven decimal places for extended costs.
export function receiptUnits(value:unknown,places=9):bigint|null{
 if(typeof value!=='string'||value.length>128||!/^\d+(?:\.\d+)?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return fraction.length<=places?BigInt(whole+fraction.padEnd(places,'0')):null;
}

export function receiptAmount(units:bigint,places=9){
 const digits=units.toString().padStart(places+1,'0');
 const fraction=digits.slice(-places).replace(/0+$/,'');
 return digits.slice(0,-places)+(fraction?'.'+fraction:'');
}

export function receiptLineBalance(row:{ordered_qty?:unknown;received_qty?:unknown;short_qty?:unknown;excess_qty?:unknown;extra_item?:unknown}){
 const ordered=receiptUnits(row.ordered_qty),received=receiptUnits(row.received_qty);
 if(ordered===null||received===null||row.extra_item!==(ordered===0n))return null;
 const remaining=ordered>received?ordered-received:0n,extra=received>ordered?received-ordered:0n;
 return receiptUnits(row.short_qty)===remaining&&receiptUnits(row.excess_qty)===extra?{ordered,received,remaining,extra}:null;
}
