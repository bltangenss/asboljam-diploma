import {createRoot} from 'react-dom/client';
import {Table,type Row} from '../../../apps/web/src/shared';

export function mountStockTable(host:HTMLElement){
 const root=createRoot(host);
 return (rows:Row[])=>root.render(<Table rows={rows} t={key=>key} columns={[
  {key:'ingredient_id',label:'Ingredient'},{key:'lot_id',label:'Lot'},{key:'on_hand_qty',label:'Quantity'},
  {key:'edit',label:'Edit',render:r=><a href={'?item='+encodeURIComponent(r.id||r.ingredient_id)}>Edit {r.id||r.ingredient_id}</a>}
 ]}/>);
}
