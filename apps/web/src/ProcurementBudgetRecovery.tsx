import {ArrowRight} from 'lucide-react';
import {type Context,type Row,fmt,name} from './shared';
import {manualTarget,savedManualBasis,validManualBudget} from './manualProcurementBasis';

function exact(value:unknown) {
  if (typeof value!=='string' || !/^\d+(?:\.\d+)?$/.test(value)) return '—';
  const [integer,fraction]=value.split('.');
  const groups=integer.replace(/\B(?=(\d{3})+(?!\d))/g,'\u202f');
  return fraction ? groups+','+fraction : groups;
}

export default function ProcurementBudgetRecovery({context:c,plan,report,requirements,canPlan}:{
  context:Context; plan:Row; report:Row; requirements:Row[]; canPlan:boolean;
}) {
  if (report?.method!=='minimum_pack_budget_v1' || report.currency!=='KZT' || !Array.isArray(report.issues)) return null;
  const w=(kk:string,ru:string)=>c.lang==='kk'?kk:ru;
  const byItem=new Map(requirements.map(row=>[row.ingredient_id,row]));
  const reasons:Record<string,string>={
    receiving_capacity:w('Қоймаға қажет мөлшер сыймайды.','На складе недостаточно места для нужного количества.'),
    no_same_day_offer:w('Сол күнге жеткізілетін ұсыныс жоқ.','Нет доступного предложения с поставкой в нужный день.'),
    pack_capacity:w('Қаптама немесе ең аз тапсырыс бос орынға сәйкес келмейді.','Фасовка и минимальная партия не позволяют разместить нужное количество.'),
    offer_limits:w('Жеткізушілердің ең көп мөлшері жеткіліксіз.','Суммарного доступного количества у поставщиков недостаточно.'),
    search_limit:w('Қаптама нұсқасы тым көп. Толық шешім тексерілмеді.','Слишком много сочетаний упаковок для полной проверки.'),
  };
  const valid=report.status==='covered' && typeof report.budget_to_enter_kzt==='string' &&
    /^\d+\.\d{2}$/.test(report.budget_to_enter_kzt) && Array.isArray(report.orders) && report.orders.length>0;
  const topUp=valid && Number(report.extra_budget_kzt)>0;
  const draftBudget=topUp?report.budget_to_enter_kzt:report.original_budget_kzt;
  const manual=plan.demand_basis==='manual_portions'||plan.manual_basis_id!=null;
  const verified=manual?plan.demand_basis==='manual_portions'&&plan.forecast_id===null&&plan.branch_id===c.branch&&
    plan.target_date===manualTarget(c)&&savedManualBasis(plan.manual_basis_evidence,c,plan.manual_basis_id,plan.target_date):
    typeof plan.forecast_id==='string'&&Boolean(plan.forecast_id);
  const editable=valid&&canPlan&&verified&&plan.input_freshness==='unchanged'&&typeof draftBudget==='string'&&validManualBudget(draftBudget);
  function openDraft(){
    if(!editable)return;
    if(manual){
      c.go('/procurement?'+new URLSearchParams({basis:'manual',branch_id:c.branch,manual_basis_id:plan.manual_basis_id,budget:draftBudget}));
      return;
    }
    const params=new URLSearchParams({forecast:plan.forecast_id,budget:draftBudget,
      strategy:plan.strategy||'point',branch_id:c.branch});
    const production=plan.production_plan_evidence?.id;
    if(production)params.set('production_plan_id',production);
    c.go('/procurement?'+params);
  }
  return <section className="budget-recovery" aria-label={w('Бюджет пен жеткізу шарттары','Бюджет и условия поставки')}>
    <h3>{w('Бюджетті арттыру көмектесе ме?','Поможет ли увеличить бюджет?')}</h3>
    {valid?<><p>{topUp?
      w('Жоспардағы барлық ингредиентке жететін ең аз бюджет','Минимальный бюджет для покрытия потребности по всем ингредиентам')+' · '+exact(report.budget_to_enter_kzt)+' ₸. '+
        w('Қосымша қажет','Нужно добавить')+' '+exact(report.extra_budget_kzt)+' ₸.':
      w('Осы бюджетке барлық қажеттілікті жабатын қаптама нұсқасы бар.','При текущем бюджете есть сочетание упаковок, которое покрывает всю потребность.')}</p>
      <details><summary>{w('Қандай қаптамалар есепке кірді','Какие упаковки вошли в расчёт')}</summary>
        <p>{w('Қаптама құны','Стоимость упаковок')} · {exact(report.minimum_purchase_cost_kzt)} ₸. {w('Қолжетімді қаптама, ең аз тапсырыс және қойма сыйымдылығы сақталды.','Учтены фасовка, минимальная партия, доступное количество и вместимость склада.')}</p>
        <div className="table-scroll" tabIndex={0} role="region" aria-label={w('Қаптама нұсқасы','Вариант комплектации')}>
          <table><thead><tr>{[w('Ингредиент','Ингредиент'),w('Жеткізуші','Поставщик'),w('Қаптама','Упаковки'),w('Мөлшері','Количество'),w('Құны','Стоимость')].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{report.orders.map((row:Row)=><tr key={row.supplier_id+'/'+row.ingredient_id}>
              <th scope="row">{name(byItem.get(row.ingredient_id)?.ingredient_name||row.ingredient_id)}</th>
              <td>{name(row.supplier_name||row.supplier_id)}</td><td>{fmt(row.packs)}</td>
              <td>{exact(row.purchased_qty)} {byItem.get(row.ingredient_id)?.unit}</td><td>{exact(row.line_cost_kzt)} ₸</td>
            </tr>)}</tbody></table></div></details>
      {editable&&<button type="button" className="text-button" onClick={openDraft}>
        {w('Осы бюджетпен жаңа есеп ашу','Открыть новый расчёт с этим бюджетом')}<ArrowRight size={15}/></button>}
    </>:<><p>{report.status==='physical_limit'?
      w('Тек бюджетті көбейту жеткіліксіз. Осы күнге қолжетімді ұсыныстар мен бос орынды тексеріңіз.','Одного увеличения бюджета недостаточно. Проверьте условия поставки и место на складе.'):
      w('Толық сатып алуға жеткілікті бюджет расталмады.','Подтвердить бюджет для полного покрытия не удалось.')}</p>
      {report.issues.length>0&&<ul>{report.issues.map((row:Row)=><li key={row.ingredient_id}>
        <strong>{name(byItem.get(row.ingredient_id)?.ingredient_name||row.ingredient_id)}</strong>{' · '}{reasons[row.reason]}
      </li>)}</ul>}</>}
  </section>;
}
