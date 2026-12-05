// A page can prepare only one print portal, including browsers with delayed afterprint.
let owner:string|null=null;
export function acquirePrintSlot(id:string){
 if(owner!==null)return false;
 owner=id;return true;
}
export function releasePrintSlot(id:string){
 if(owner!==id)return false;
 owner=null;return true;
}
