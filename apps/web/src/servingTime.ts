export function clockMinutes(value:unknown){
 if(typeof value!=='string'||value.length!==5||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return null;
 return Number(value.slice(0,2))*60+Number(value.slice(3));
}
