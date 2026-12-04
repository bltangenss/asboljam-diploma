import type {Lang} from './shared';

export const posFileAccept='.csv,.tsv,.txt';
const limit=20*1024*1024;
type Encoding='utf-8'|'utf-8-sig'|'utf-16-le'|'utf-16-be';
type Delimiter=','|';'|'\t';
export type PosFile={base64:string;encoding:Encoding;sha256:string;delimiter:Delimiter|null};
export const posEncodingLabel=(value:Encoding)=>({'utf-8':'UTF-8','utf-8-sig':'UTF-8 (BOM)','utf-16-le':'UTF-16LE','utf-16-be':'UTF-16BE'})[value];

export function declaredPosDelimiter(text:string):Delimiter|null {
 const match=/^\uFEFF?sep=([,;\t])(?:\r\n|\r|\n)/i.exec(text);
 return match ? match[1] as Delimiter : null;
}

export function posDelimiterMessage(lang:Lang){
 return lang==='kk'?'Файлдың бірінші жолында (sep=) көрсетілген бөлгішті таңдаңыз.':'Выберите разделитель, указанный в первой строке файла (sep=).';
}

export function matchesPosFile(file:PosFile|null,result:{received_file_sha256?:string;received_file_encoding?:string}|null|undefined){
 return file!=null&&result?.received_file_sha256===file.sha256&&result.received_file_encoding===file.encoding;
}

type TextEvidence={received_pos_text_sha256?:string;received_text_sha256?:string;received_file_sha256?:string;received_file_encoding?:string};
export function matchesPosText(sha256:string,result:TextEvidence|null|undefined,stage:'inspect'|'transfer'){
 if(!sha256||!result||result.received_file_sha256!==undefined||result.received_file_encoding!==undefined)return false;
 return (stage==='inspect'?result.received_pos_text_sha256:result.received_text_sha256)===sha256;
}

export async function pastedPosDigest(text:string){
 if(text.length>limit)throw new Error('size');
 const bytes=new TextEncoder().encode(text);
 if(bytes.length>limit)throw new Error('size');
 if(!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))throw new Error('text');
 return sha256Of(bytes);
}

async function sha256Of(bytes:Uint8Array<ArrayBuffer>){
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function sampleDelimiter(text:string):Delimiter|null{
 const options:Delimiter[]=[',',';','\t'];
 const records:number[][]=[];
 let counts=[0,0,0],quoted=false,nonempty=false;
 const end=Math.min(text.length,128*1024);
 for(let i=0;i<end&&records.length<5;i++){
  const ch=text[i];
  if(ch==='"'){
   nonempty=true;
   if(quoted&&text[i+1]==='"'){i++;continue}
   quoted=!quoted;
  }else if(!quoted&&(ch==='\r'||ch==='\n')){
   if(nonempty)records.push(counts);
   counts=[0,0,0];nonempty=false;
   if(ch==='\r'&&text[i+1]==='\n')i++;
  }else{
   nonempty=true;
   const index=quoted?-1:options.indexOf(ch as Delimiter);
   if(index>=0)counts[index]++;
  }
 }
 if(!quoted&&nonempty&&end===text.length)records.push(counts);
 if(!records.length)return null;
 const consistent=options.filter((_,i)=>records[0][i]>0&&records.every(record=>record[i]===records[0][i]));
 return consistent.length===1?consistent[0]:null;
}

function encodeBase64(bytes:Uint8Array){
 const blocks:string[]=[];
 // A multiple of three leaves base64 padding only at the very end.
 const blockSize=24*1024;
 for(let offset=0;offset<bytes.length;offset+=blockSize){
  blocks.push(btoa(String.fromCharCode(...bytes.subarray(offset,offset+blockSize))));
 }
 return blocks.join('');
}

export async function readPosFile(file:File):Promise<PosFile>{
 if(!/\.(csv|tsv|txt)$/i.test(file.name)||file.size>limit)throw new Error('format');
 const bytes=new Uint8Array(await file.arrayBuffer());
 const [a,b,c,d]=bytes;
 if((a===0xff&&b===0xfe&&c===0&&d===0)||(a===0&&b===0&&c===0xfe&&d===0xff))throw new Error('encoding');
 const encoding:Encoding=a===0xff&&b===0xfe?'utf-16-le':a===0xfe&&b===0xff?'utf-16-be':
  a===0xef&&b===0xbb&&c===0xbf?'utf-8-sig':'utf-8';
 const decoder=encoding==='utf-16-le'?'utf-16le':encoding==='utf-16-be'?'utf-16be':'utf-8';
 const text=new TextDecoder(decoder,{fatal:true}).decode(bytes);
 if(!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)||text.startsWith('%PDF-')||/^[\ufeff\ufffe]/.test(text))throw new Error('encoding');
 const sha256=await sha256Of(bytes);
 return {base64:encodeBase64(bytes),encoding,sha256,delimiter:declaredPosDelimiter(text)??(/\.tsv$/i.test(file.name)?'\t':sampleDelimiter(text))};
}

export function posFileError(error:unknown,lang:Lang){
 if(error instanceof Error&&error.message==='format'){
  return lang==='kk'?'20 MiB дейінгі CSV, TSV немесе TXT файлын таңдаңыз.':'Выберите файл CSV, TSV или TXT размером до 20 MiB.';
 }
 return lang==='kk'?'Мәтінді оқу мүмкін болмады. Файлды UTF-8 немесе BOM белгісі бар UTF-16 форматында сақтаңыз.':
  'Не удалось прочитать текст. Сохраните файл в UTF-8 или в UTF-16 с меткой кодировки (BOM).';
}

export function posFileHint(lang:Lang){
 return lang==='kk'?'CSV, TSV немесе TXT, 20 MiB дейін. Excel-де «Мәтін Unicode» пішімін таңдауға болады.':
  'CSV, TSV или TXT до 20 MiB. В Excel можно выбрать формат «Текст Юникод».';
}
