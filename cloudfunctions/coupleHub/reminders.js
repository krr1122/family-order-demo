'use strict'

// 只使用本厨房已有的记录，按查看者角色生成可以直接处理的提醒。
function reminders(today,stock,buy) {
  const rows=[]
  const add=(target,text)=>rows.push({target,text})
  const pending=buy.pending
  if(pending){
    if(pending.outdated)add('week','周采购有变动，请'+(pending.mine?'撤回':'退回')+'后重算')
    else if(!pending.mine)add('week','搭档等你核对周采购 · '+pending.rows.length+' 项')
  }
  const expired=stock.items.filter(x=>x.expired)
  const soon=stock.items.filter(x=>x.soon)
  const summary=items=>items.slice(0,2).map(x=>x.name).join('、')+(items.length>2?'等 '+items.length+' 项':'')
  if(expired.length)add('fridge',summary(expired)+'已过期，去核对冰箱')
  if(soon.length)add('fridge',summary(soon)+'临期，看看剩余用量')
  for(const m of today.meals){
    if(!['breakfast','dinner'].includes(m.mealType))continue
    if(m.draftOrders.some(x=>x.mine))add(m.mealType,'你的'+(m.mealType==='dinner'?'晚餐':'午餐')+'草稿待确认')
  }
  if(!pending&&buy.active&&buy.active.end>=today.date){
    const count=buy.active.rows.filter(x=>!x.picked).length
    if(buy.active.menuChanged)add('week','共享菜单已换，记得核对周采购')
    else if(count)add('week','周采购还有 '+count+' 项待买')
  }
  return rows
}
module.exports={reminders}
