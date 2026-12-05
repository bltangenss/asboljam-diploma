import {expect,test} from '@playwright/test';
import {compareSupplierOffers} from '../../apps/web/src/compareSupplierOffers';

const flour = {ingredient_id:'0007', unit:'kg', data_origin:'REAL'};

function supplier(id: string, terms: Record<string,unknown> = {}) {
  return {supplier_id:id, supplier_name:'Fixture '+id, data_origin:'REAL', lead_time_days:5,
    offers:[{supplier_id:id, ingredient_id:'0007', data_origin:'REAL', unit_cost_kzt:'100',
             pack_qty:'1', min_packs:1, max_packs:50, lead_time_days:0, ...terms}]};
}

test('full single-supplier lots rank by actual outlay with MOQ then excess and stable supplier id', () => {
  const rows = compareSupplierOffers(flour, '2,4', [supplier('A',{pack_qty:'5',unit_cost_kzt:'95',min_packs:2}),
    supplier('C',{pack_qty:'1.5',unit_cost_kzt:'110'}),supplier('B',{unit_cost_kzt:'110'}),
    supplier('free',{unit_cost_kzt:'-0.00'}),supplier('D',{pack_qty:'4',unit_cost_kzt:'82.50'})])!;
  expect(rows.map(r=>r.supplier_id)).toEqual(['free','B','C','D','A']);
  expect(rows[0]).toMatchObject({status:'eligible',total_cost_kzt:'0',packs:'3',quantity:'3',surplus_qty:'0.6'});
  expect(rows[1]).toMatchObject({lead_time_days:0,packs:'3',pack_qty:'1',unit_cost_kzt:'110',total_cost_kzt:'330'});
  expect(rows[2]).toMatchObject({packs:'2',quantity:'3',surplus_qty:'0.6',total_cost_kzt:'330'});
  expect(rows[4]).toMatchObject({packs:'2',quantity:'10',total_cost_kzt:'950',surplus_qty:'7.6'});
});

test('insufficient maximum, zero availability and positive offer lead remain visible without price ranking', () => {
  const rows=compareSupplierOffers(flour,'5.01',[
    supplier('D',{pack_qty:'2',max_packs:2}),supplier('C',{lead_time_days:2,unit_cost_kzt:'0'}),
    supplier('B',{lead_time_days:3,min_packs:0,max_packs:0}),supplier('E',{min_packs:0}),
    supplier('A',{pack_qty:'2',lead_time_days:1,max_packs:2})])!;
  expect(rows.map(r=>r.supplier_id)).toEqual(['E','A','B','C','D']);
  expect(rows[0]).toMatchObject({status:'eligible',packs:'6',quantity:'6',total_cost_kzt:'600'});
  expect(rows[1]).toMatchObject({status:'unavailable',reasons:['lead_time','max_packs'],total_cost_kzt:null,max_qty:'4',shortfall_qty:'1.01'});
  expect(rows[2]).toMatchObject({status:'unavailable',reasons:['lead_time','no_packs'],max_qty:'0',shortfall_qty:'5.01',packs:null});
  expect(rows[3]).toMatchObject({status:'unavailable',reasons:['lead_time'],packs:'6',shortfall_qty:'0',total_cost_kzt:'0'});
  expect(rows[4]).toMatchObject({status:'unavailable',reasons:['max_packs'],quantity:null,total_cost_kzt:null,shortfall_qty:'1.01'});
});

test('litres and very small decimal packs retain exact costs and integer ceilings', () => {
  const oil = {...flour,unit:'L'};
  const terms = [supplier('001',{unit:'L',pack_qty:'1E-9',unit_cost_kzt:'0.00000000100',min_packs:0,max_packs:1_000_000_000})];
  expect(compareSupplierOffers(oil,'0.000000001',terms)?.[0]).toMatchObject(
    {packs:'1',quantity:'0.000000001',surplus_qty:'0',total_cost_kzt:'0.000000000000000001'});
  const bottles = [supplier('001',{unit:'L',pack_qty:'0.1',unit_cost_kzt:'1.234567891'})];
  expect(compareSupplierOffers(oil,'0.3',bottles)?.[0]).toMatchObject({packs:'3',total_cost_kzt:'0.3703703673'});
  expect(compareSupplierOffers(oil,'0.300000001',bottles)?.[0]).toMatchObject({packs:'4',quantity:'0.4',surplus_qty:'0.099999999'});
  expect(compareSupplierOffers(flour,'1000000000000',[supplier('001',{pack_qty:'1E+12',unit_cost_kzt:'1000000000000',min_packs:1_000_000_000,max_packs:1_000_000_000})])?.[0]).toMatchObject({
    packs:'1000000000',quantity:'1000000000000000000000',total_cost_kzt:'1000000000000000000000000000000000'});
});

test('malformed or duplicate terms visibly stay unverified, missing offers and mixed sources stay distinct', () => {
  const first=supplier('X'), duplicate={...first,offers:[...first.offers,...first.offers]};
  for(const invalid of [duplicate,supplier('Y',{unit:'L'}),supplier('Y',{unit_cost_kzt:null}),
    supplier('Y',{pack_qty:1}),supplier('Y',{min_packs:3,max_packs:2}),supplier('Y',{max_packs:-1}),
    supplier('Y',{lead_time_days:'0'}),supplier('Y',{unit_cost_kzt:'1E-10'}),supplier('Y',{pack_qty:'0'})]){
    expect(compareSupplierOffers(flour,'0.5',[invalid])?.[0]).toMatchObject({status:'unverified',reasons:['invalid_terms'],packs:null,total_cost_kzt:null});
  }
  for(const input of ['','0','-0.1','1E-9','1.0000000001','1000000000000.000000001'])expect(compareSupplierOffers(flour,input,[first])).toBeNull();
  expect(compareSupplierOffers(flour,'1',[{...first, offers:[]}])).toEqual([]);
  expect(compareSupplierOffers(flour,'1',[supplier('Y',{ingredient_id:'another'})])).toEqual([]);
  expect(compareSupplierOffers(flour,'1',[first,first])).toBeNull();
  expect(compareSupplierOffers(flour,'1',[supplier('Y',{supplier_id:'X'})])).toBeNull();
  expect(compareSupplierOffers(flour,'1',[supplier('Y',{data_origin:'SYNTHETIC'})])).toBeNull();
});
