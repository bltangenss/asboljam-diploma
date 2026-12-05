// Imported prices may use exponents, including historic values such as 1E-9.
export function packCost(quantity:unknown,cost:unknown){
 const parse=(input:unknown)=>{
  const match=/^\+?(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(input??''));
  if(!match)return null;
  const exponent=Number(match[3]||0);
  if(!Number.isSafeInteger(exponent)||Math.abs(exponent)>30)return null;
  return {digits:BigInt(match[1]+(match[2]||'')),scale:(match[2]?.length||0)-exponent};
 };
 const a=parse(quantity),b=parse(cost);
 if(!a||!b)return '—';
 let scale=a.scale+b.scale,digits=a.digits*b.digits;
 if(scale<0){digits*=10n**BigInt(-scale);scale=0}
 const value=digits.toString().padStart(scale+1,'0');
 return (scale?value.slice(0,-scale)+'.'+value.slice(-scale):value).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1')+' ₸';
}
