'use strict'
const {createHash}=require('crypto')
const dayAt=ms=>new Date(ms+28800000).toISOString().slice(0,10)
function recipeKey(row){
  const ingredients=(row.ingredients||[]).map(x=>typeof x==='string'?x:[x.name,x.amount,x.quantity,x.unit])
  return createHash('sha256').update(JSON.stringify([row.name,row.minutes||0,row.cuisine||'home',ingredients])).digest('hex')
}
// 家庭只保留最近一次双方可见的菜单。输入的个人偏好、库存、采购估算不随菜单写入。
function createWeek({db,now,memberOf,collections,fetchDoc,withTransaction,check,invalid,recordKey,addActivity,verifyStock}){
  const idFor=m=>recordKey(m.pairId,'week','current')
  async function read(handle,member){
    const row=await fetchDoc(handle,collections.sharedMenus,idFor(member))
    check(!row||row.pairId===member.pairId&&row.kind==='week','WEEK_READ','暂时无法查看周菜单。')
    return {revision:row?row.revision:0,plan:row?row.plan:null,today:dayAt(now())}
  }
  return async(event,openId)=>{
    if(event.op==='get')return read(db,await memberOf(db,openId))
    invalid(event.op==='save' && ['breakfast','dinner','both'].includes(event.mode))
    const meals=event.mode==='both'?['breakfast','dinner']:[event.mode]
    invalid(Array.isArray(event.slots)&&event.slots.length===7*meals.length)
    const ids=new Set()
    for(const slot of event.slots){
      invalid(Array.isArray(slot)&&slot.length<=2)
      for(const x of slot){
        invalid(x&&typeof x.id==='string'&&x.id.trim()&&x.id.length<=160&&typeof x.key==='string')
        ids.add(x.id)
      }
      invalid(new Set(slot.map(x=>x.id)).size===slot.length)
    }
    invalid(ids.size>0)
    return withTransaction(async tx=>{
      const member=await memberOf(tx,openId)
      const previous=await read(tx,member)
      const start=now()
      check(previous.revision===event.revision&&event.start===dayAt(start),'STALE_WEEK','共享菜单或日期已变，请先查看最新菜单再重新生成。')
      await verifyStock(tx,member,event)
      const dishes=new Map()
      await Promise.all(Array.from(ids).map(async id=>{
        const dish=await fetchDoc(tx,collections.dishes,recordKey(member.pairId,'dishes',id))
        check(dish&&dish.pairId===member.pairId&&dish.isActive!==false&&['home','staple'].includes(dish.cuisine||'home'),
          'WEEK_CHANGED','有菜品不可用，请重新生成。')
        dishes.set(id,{id,name:dish.name,key:recipeKey(dish)})
      }))
      const slots=event.slots.map((list,i)=>({
        date:dayAt(start+86400000*Math.floor(i/meals.length)),meal:meals[i%meals.length],
        dishes:list.map(x=>{
          const dish=dishes.get(x.id)
          check(dish.key===x.key,'WEEK_CHANGED','菜谱已更新，请重新核对周菜单。')
          return dish
        })
      }))
      const plan={start:event.start,mode:event.mode,slots}
      const revision=previous.revision+1
      check(dayAt(now())===event.start,'STALE_WEEK','已跨日，请重新生成。')
      await tx.collection(collections.sharedMenus).doc(idFor(member)).set({data:{pairId:member.pairId,kind:'week',plan,revision}})
      await addActivity(tx,member,'week','save','分享了 '+plan.start+' 起的一周菜单')
      return {plan,revision,today:event.start}
    })
  }
}
// 预览和提交使用同一检查，防止搭档换菜单后仍从旧页面下单。
async function verifyWeekSlot(handle,{fetchDoc,recordKey,collections,check},pairId,revision,date,meal,ids){
  if(revision===undefined)return
  const saved=await fetchDoc(handle,collections.sharedMenus,recordKey(pairId,'week','current'))
  const slot=saved&&saved.kind==='week'&&saved.pairId===pairId&&saved.revision===revision&&
    saved.plan.slots.find(s=>s.date===date&&s.meal===meal)
  check(slot&&slot.dishes.length===ids.length&&slot.dishes.every((d,i)=>d.id===ids[i]),
    'STALE_WEEK','共享菜单已变化，请重新查看已共享菜单再点单。')
}
module.exports={createWeek,recipeKey,verifyWeekSlot}
