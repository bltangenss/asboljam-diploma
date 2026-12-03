import {expect,type Page} from '@playwright/test';

export const ru={
 today:'Сегодня',purchase:'Закупки',stock:'Склад',data:'Данные',more:'Ещё',
 desktop:'Рабочий день',mobile:'Быстрая навигация',drawer:'Рабочее меню',section:'Навигация раздела',
 suppliers:'Поставщики и цены',actual:'Сравнить цены фактических закупок',
 cost:'Стоимость рецептов',target:'Проверить целевой фудкост',percent:'Целевая доля сырья, %',
 compare:'Проверить меню',results:'Сравнение меню с целью',basis:'Источник цен',
 ingredient:'Ингредиент для сравнения',suppliersSubmit:'Показать сравнение',rows:'Цены по поставщикам',
};
export const kk:typeof ru={
 today:'Бүгін',purchase:'Сатып алу',stock:'Қойма',data:'Деректер',more:'Тағы',
 desktop:'Жұмыс күні',mobile:'Жылдам навигация',drawer:'Жұмыс мәзірі',section:'Бөлім ішіндегі навигация',
 suppliers:'Жеткізушілер және бағалар',actual:'Нақты сатып алу бағаларын салыстыру',
 cost:'Рецепт құны',target:'Шикізат құнының мақсатты үлесін тексеру',percent:'Шикізаттың мақсатты үлесі, %',
 compare:'Мәзірді тексеру',results:'Мәзірді межемен салыстыру',basis:'Баға көзі',
 ingredient:'Салыстырылатын ингредиент',suppliersSubmit:'Салыстыруды көрсету',rows:'Жеткізушілер бойынша бағалар',
};

export async function navigate(page:Page,t:typeof ru,target:'today'|'purchase'|'data'|'stock'){
 const mobile=(page.viewportSize()?.width||1440)<700;
 const nav=page.getByRole('navigation',{name:mobile?t.mobile:t.desktop,exact:true});
 if(mobile&&target==='data'){
  await nav.getByRole('button',{name:t.more,exact:true}).click();
  await page.getByRole('dialog',{name:t.drawer}).getByRole('button',{name:t.data,exact:true}).click();
 }else await nav.getByRole('button',{name:t[target],exact:true}).click();
}

export async function procurementSuppliers(page:Page,t:typeof ru){
 await navigate(page,t,'purchase');
 await page.getByRole('navigation',{name:t.section}).getByRole('link',{name:t.suppliers,exact:true}).click();
 await expect(page).toHaveURL(/\/suppliers$/);
}

export async function ingredientTarget(page:Page,t:typeof ru){
 await navigate(page,t,'data');
 await page.getByRole('navigation',{name:t.section}).getByRole('link',{name:t.cost,exact:true}).click();
 await expect(page).toHaveURL(/\/cost-insights$/);
 await page.locator('summary').filter({hasText:t.target}).click();
}
