// The API remains authoritative. These are web pages the warehouse role can actually read.
const warehouseRoutes=new Set(['dashboard','inventory','expiry-actions','workload','cooking','meal-reservations',
 'data','imports','cost-insights','profile','settings']);

export function canOpenSection(role:string,section:string){
 return role==='warehouse'?warehouseRoutes.has(section):['admin','manager','analyst'].includes(role);
}
