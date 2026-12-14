'use strict'

const food=require('./food')
const {createHash}=require('crypto')
const MAX_DISHES = 8
const MAX_TOTAL = 300
const ONE_HOUR = 3600000
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key)
function chinaDate(now) { return new Date(now + 8 * ONE_HOUR).toISOString().slice(0, 10) }
function plainText(value, limit) {
  return typeof value === 'string' && value.length <= limit &&
    !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(value) ? value.trim() : ''
}
function fromIngredient(input) {
  const row=food.parse(input)
  return {name:plainText(row.name,100),detail:plainText(row.detail,240)}
}
function mergeNames(values) { return [...new Set(values.map(food.key).filter(Boolean))] }
// 已有清单没有可靠来源信息，首次升级全部视为手动补充。
function sources(record) {
  const slots=Array.isArray(record?.tableSources)?record.tableSources:[]
  const manual=mergeNames(record?.manualExtras || record?.extras || [])
  return {slots,manual}
}
// 旧记录可能同时标记“已有”和“仍有一桌需要”。采购与今日概览采用同一规则。
function effectiveHome(record){
  const needed=new Set(sources(record).slots.flatMap(s=>s.names||[]).map(food.key))
  return (record && Array.isArray(record.atHome)?record.atHome:[]).filter(x=>!needed.has(food.key(x)))
}
function sourceKey(event,member,invalid){
  if(!event.origin)return ''
  invalid(['table','shared'].includes(event.origin)&&['breakfast','dinner'].includes(event.mealType))
  invalid(event.origin!=='shared'||event.mealType==='dinner')
  return [member.role,event.origin,event.mealType].join('-')
}
function fingerprint(record,key,member,date,dishIds,preview){
  return createHash('sha256').update(JSON.stringify([member.pairId,key,date,dishIds,preview,
    record?.shoppingRevision||0,record?.atHome||[],record?.extras||[]])).digest('hex')
}
function createMenuShopping({db,verifyStock,withTransaction,memberOf,fetchDoc,recordKey,collections,validate,check,invalid,addActivity,now=Date.now}) {
  function getDishIds(event) {
    invalid(Array.isArray(event.dishIds) && event.dishIds.length > 0 && event.dishIds.length <= MAX_DISHES)
    const ids = event.dishIds.map((value) => plainText(value,160))
    invalid(ids.every(Boolean))
    return [...new Set(ids)]
  }
  async function buildIngredients(handle, member, dishIds) {
    const dishRows = await Promise.all(dishIds.map(id =>
      fetchDoc(handle, collections.dishes, recordKey(member.pairId, 'dishes', id))))
    check(dishRows.every(row=>row&&row.pairId===member.pairId&&row.isActive!==false&&plainText(row.name,80)),
      'SHOPPING_DISH_NOT_FOUND','菜单已变化，有菜品已下架或不可用，请重新查看。')
    const found = new Map()
    const unknownDishes = []
    for (const dish of dishRows) {
      let known = false
      for (const raw of (Array.isArray(dish.ingredients) ? dish.ingredients : [])) {
        const {name,detail} = fromIngredient(raw)
        if(!name) continue
        known = true
        if(!found.has(name)) found.set(name,new Set())
        if(detail) found.get(name).add(detail)
      }
      if(!known && !unknownDishes.includes(dish.name)) unknownDishes.push(dish.name)
    }
    const ingredients = [...found.entries()].map(([name, hints]) =>
      ({name,detail:[...hints].slice(0,4).join('；').slice(0,240)}))
    check(ingredients.length<=MAX_TOTAL,'SHOPPING_FULL','这组选菜的食材太多，请分开整理。')
    return {ingredients,unknownDishes}
  }
  function readList(record, field) {
    return [...new Set((record && Array.isArray(record[field]) ? record[field] : []).map(x=>food.key(plainText(x,100))).filter(Boolean))]
  }
  const validRecord = (record, member, date) => record && record.pairId === member.pairId && record.date === date


  return async function menuShopping(event,openId) {
    invalid(['get','preview','add','replaceTable'].includes(event.op))
    if(event.op === 'get') {
      const date = validate(own(event,'date') ? event.date : chinaDate(now()), ['date'])
      const member = await memberOf(db,openId)
      const record = await fetchDoc(db,collections.shopping,recordKey(member.pairId,'shopping',date))
      const current = validRecord(record,member,date) ? record : null
      return {date,extras:readList(current,'extras'),atHome:effectiveHome(current).map(food.key)}
    }
    const dishIds=getDishIds(event)
    if(event.op === 'preview') {
      const member=await memberOf(db,openId)
      const date=chinaDate(now())
      await verifyStock(db,member,event)
      const preview = await buildIngredients(db,member,dishIds)
      const record = await fetchDoc(db,collections.shopping,recordKey(member.pairId,'shopping',date))
      const available = new Set(validRecord(record,member,date) ? effectiveHome(record).map(food.key) : [])
      const key=sourceKey(event,member,invalid)
      const prior=sources(record).slots.find(slot=>slot.key===key)
      const meta=key ? {revision:fingerprint(record,key,member,date,dishIds,preview),previous:prior?.names||[]} : {}
      return {date,...preview,...meta,atHome:preview.ingredients.filter(row=>available.has(row.name)).map(row=>row.name)}
    }
    const date=validate(event.date,['date'])
    check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
    const have = own(event,'haveNames') ? event.haveNames : []
    invalid(Array.isArray(event.names)&&Array.isArray(have)&&event.names.length+have.length>0&&event.names.length+have.length<=MAX_TOTAL)
    const names=[...new Set(event.names.map(value=>food.key(plainText(value,100))))]
    const homeNames=[...new Set(have.map(value=>food.key(plainText(value,100))))]
    invalid(names.every(Boolean)&&homeNames.every(Boolean)&&!homeNames.some(name=>names.includes(name)))
    return withTransaction(async tx=>{
      check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
      const member=await memberOf(tx,openId)
      await verifyStock(tx,member,event)
      const preview=await buildIngredients(tx,member,dishIds)
      const {ingredients}=preview
      const admissible=new Set(ingredients.map(row=>row.name))
      check(names.concat(homeNames).every(name=>admissible.has(name)),'SHOPPING_INGREDIENT_CHANGED','菜单中的食材已变化，请刷新预览后重选。')
      const id=recordKey(member.pairId,'shopping',date)
      const record=await fetchDoc(tx,collections.shopping,id)
      check(!record||(record.pairId===member.pairId&&record.date===date),'SHOPPING_UNAVAILABLE','暂时无法更新采购清单。')
      const prior=readList(record,'extras')
      const replacing=event.op==='replaceTable'
      const {slots,manual}=sources(record)
      const key=sourceKey(event,member,invalid)
      let tableSources=slots, manualExtras=manual
      if(replacing){
        invalid(key && typeof event.revision==='string')
        check(fingerprint(record,key,member,date,dishIds,preview)===event.revision,
          'STALE_TABLE','采购清单或菜谱已变化，请重新核对后再保存。')
        check(!preview.unknownDishes.length && admissible.size===names.length+homeNames.length,
          'INCOMPLETE_TABLE','请先补全菜品的食材，避免误删上一桌的采购项。')
        tableSources=slots.filter(row=>row.key!==key).concat({key,dishIds,names})
      }else {
        invalid(!key)
        manualExtras=mergeNames(manual.concat(names))
      }
      const merged=mergeNames(manualExtras.concat(...tableSources.map(s=>s.names)))
      const added=merged.filter(name=>!prior.includes(name))
      const removed=prior.filter(name=>!merged.includes(name))
      const previouslyHome=readList(record,'atHome')
      const newHome=new Set(previouslyHome)
      names.forEach(name=>newHome.delete(name))
      homeNames.forEach(name=>newHome.add(name))
      // 自动配餐只代表当前来源有余量，不能冲掉另一桌或手动添加的需求。
      const protectedNames=replacing?merged:tableSources.flatMap(s=>s.names)
      protectedNames.forEach(name=>newHome.delete(name))
      const atHome=[...newHome]
      const changedAvailability=previouslyHome.length!==atHome.length||previouslyHome.some(name=>!newHome.has(name))
      const changedSources=manualExtras.length!==manual.length||JSON.stringify(tableSources)!==JSON.stringify(slots)
      if(!changedSources&&!changedAvailability)return {date,extras:prior,atHome,added,addedCount:0,changed:false}
      const patch={extras:merged,atHome,manualExtras,tableSources,shoppingRevision:(record?.shoppingRevision||0)+1}
      check(merged.length<=MAX_TOTAL&&atHome.length<=MAX_TOTAL,'SHOPPING_FULL','今天的食材清单已达上限。')
      const ref=tx.collection(collections.shopping).doc(id)
      check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
      if(record) await ref.update({data:patch})
      else await ref.set({data:{date,pairId:member.pairId,items:[],...patch}})
      if(replacing) await addActivity(tx,member,'shopping','update', '更新'+(event.mealType==='dinner'?'晚餐':'午餐')+'采购，新增 '+added.length+' 项，移除 '+removed.length+' 项')
      else if(added.length) await addActivity(tx,member,'shopping','add','补充采购 · '+added.join('、').slice(0,180))
      else await addActivity(tx,member,'shopping','update','更新了家里已有的食材')
      return {date,extras:merged,atHome,added,removed,addedCount:added.length,changed:true}
    })
  }
}

module.exports={createMenuShopping,effectiveHome}
