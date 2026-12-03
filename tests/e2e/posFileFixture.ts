import {createHash} from 'node:crypto';

// These fixtures emulate only the original-byte metadata and canonical header examples.
export function fixtureFile(base64:string,delimiter:string){
 const bytes=Buffer.from(base64,'base64');
 const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16-le':
  bytes[0]===0xfe&&bytes[1]===0xff?'utf-16-be':
  bytes.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf]))?'utf-8-sig':'utf-8';
 const decoder=encoding==='utf-16-le'?'utf-16le':encoding==='utf-16-be'?'utf-16be':'utf-8';
 const headers=new TextDecoder(decoder).decode(bytes).split(/\r?\n/,1)[0].split(delimiter);
 const evidence={received_file_sha256:createHash('sha256').update(bytes).digest('hex'),received_file_encoding:encoding};
 const fields=['date','branch_id','meal_id','units_sold','available_portions','stockout_flag','is_open','promo','price_kzt','data_origin'];
 const suggested=Object.fromEntries(headers.map(header=>[header.trim().toLowerCase(),header]).filter(([field])=>fields.includes(field)));
 const scope=Object.fromEntries(Object.entries(suggested).filter(([field])=>['date','branch_id','data_origin'].includes(field)).map(([field,header])=>[header,field]));
 return {evidence,columns:{headers,suggested_columns:suggested,scope_columns:scope}};
}
