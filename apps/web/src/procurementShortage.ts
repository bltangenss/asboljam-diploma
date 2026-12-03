// Use the same absolute threshold as the procurement engine. Compare significant digits
// before converting to a display number so precision near 0.000001 is preserved.
export function procurementQuantity(value:unknown){
 const text=typeof value==='number'&&Number.isFinite(value)&&value>=0?String(value):value;
 if(typeof text!=='string')return null;
 const parsed=/^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
 if(!parsed)return null;
 const fraction=parsed[2]??parsed[3]??'';
 const significant=((parsed[1]??'')+fraction).replace(/^0+/,'');
 if(!significant)return {key:'0',aboveTolerance:false,label:'0'};
 const digits=significant.replace(/0+$/,'');
 const magnitude=BigInt(parsed[4]??0)+BigInt(significant.length-1-fraction.length);
 const key=digits+'e'+magnitude;
 const aboveTolerance=magnitude> -6n||(magnitude=== -6n&&digits!=='1');
 // Keep the familiar three decimal places for ordinary kitchen quantities. Below
 // one thousandth show the exact quantity. Very large exponents stay compact.
 if(magnitude>= -3n&&magnitude<=11n){
  const keep=Number(magnitude)+4;
  const thousandths=Number(digits.slice(0,keep).padEnd(keep,'0'))+(digits[keep]>='5'?1:0);
  const whole=String(Math.floor(thousandths/1000)).replace(/\B(?=(\d{3})+(?!\d))/g,'\u00a0');
  const tail=String(thousandths%1000).padStart(3,'0').replace(/0+$/,'');
  return {key,aboveTolerance,label:tail?whole+','+tail:whole};
 }
 const mantissa=digits[0]+(digits.length>1?','+digits.slice(1):'');
 let label:string;
 if(magnitude< -12n||magnitude>20n)label=mantissa+'e'+magnitude;
 else if(magnitude<0n)label='0,'+'0'.repeat(Number(-magnitude-1n))+digits;
 else{
  const point=Number(magnitude+1n);
  label=digits.length>point?digits.slice(0,point)+','+digits.slice(point):digits.padEnd(point,'0');
 }
 return {key,aboveTolerance,label};
}
