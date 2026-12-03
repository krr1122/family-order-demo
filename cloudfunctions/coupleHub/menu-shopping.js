'use strict'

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
  if (typeof input === 'string') return { name: plainText(input, 100), detail: '' }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { name: '', detail: '' }
  const name = plainText(input.name, 100)
  const quantity = plainText(input.quantity, 100)
  const amount = plainText(input.amount, 100)
  const unit = plainText(input.unit, 25)
  const hints = [...new Set([quantity,amount].filter(Boolean))]
    .map(part => unit && !part.endsWith(unit) ? part + ' ' + unit : part)
  return { name, detail: hints.join(' / ') }
}
function createMenuShopping({db,withTransaction,memberOf,fetchDoc,recordKey,collections,validate,check,invalid,addActivity,now=Date.now}) {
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
    return [...new Set((record && Array.isArray(record[field]) ? record[field] : []).map(x=>plainText(x,100)).filter(Boolean))]
  }
  const validRecord = (record, member, date) => record && record.pairId === member.pairId && record.date === date


  return async function menuShopping(event,openId) {
    invalid(['get','preview','add'].includes(event.op))
    if(event.op === 'get') {
      const date = validate(own(event,'date') ? event.date : chinaDate(now()), ['date'])
      const member = await memberOf(db,openId)
      const record = await fetchDoc(db,collections.shopping,recordKey(member.pairId,'shopping',date))
      const current = validRecord(record,member,date) ? record : null
      return {date,extras:readList(current,'extras'),atHome:readList(current,'atHome')}
    }
    const dishIds=getDishIds(event)
    if(event.op === 'preview') {
      const member=await memberOf(db,openId)
      const date=chinaDate(now())
      const preview = await buildIngredients(db,member,dishIds)
      const record = await fetchDoc(db,collections.shopping,recordKey(member.pairId,'shopping',date))
      const available = new Set(validRecord(record,member,date) ? readList(record,'atHome') : [])
      return {date,...preview,atHome:preview.ingredients.filter(row=>available.has(row.name)).map(row=>row.name)}
    }
    const date=validate(event.date,['date'])
    check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
    const have = own(event,'haveNames') ? event.haveNames : []
    invalid(Array.isArray(event.names)&&Array.isArray(have)&&event.names.length+have.length>0&&event.names.length+have.length<=MAX_TOTAL)
    const names=[...new Set(event.names.map(value=>plainText(value,100)))]
    const homeNames=[...new Set(have.map(value=>plainText(value,100)))]
    invalid(names.every(Boolean)&&homeNames.every(Boolean)&&!homeNames.some(name=>names.includes(name)))
    return withTransaction(async tx=>{
      check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
      const member=await memberOf(tx,openId)
      const {ingredients}=await buildIngredients(tx,member,dishIds)
      const admissible=new Set(ingredients.map(row=>row.name))
      check(names.concat(homeNames).every(name=>admissible.has(name)),'SHOPPING_INGREDIENT_CHANGED','菜单中的食材已变化，请刷新预览后重选。')
      const id=recordKey(member.pairId,'shopping',date)
      const record=await fetchDoc(tx,collections.shopping,id)
      check(!record||(record.pairId===member.pairId&&record.date===date),'SHOPPING_UNAVAILABLE','暂时无法更新采购清单。')
      const extras=readList(record,'extras')
      const prior=new Set(extras)
      const added=names.filter(name=>!prior.has(name))
      const previouslyHome=readList(record,'atHome')
      const newHome=new Set(previouslyHome)
      names.forEach(name=>newHome.delete(name))
      homeNames.forEach(name=>newHome.add(name))
      const atHome=[...newHome]
      const changedAvailability=previouslyHome.length!==atHome.length||previouslyHome.some(name=>!newHome.has(name))
      if(!added.length&&!changedAvailability) return {date,extras,atHome,added,addedCount:0,changed:false}
      const merged=extras.concat(added)
      check(merged.length<=MAX_TOTAL&&atHome.length<=MAX_TOTAL,'SHOPPING_FULL','今天的食材清单已达上限。')
      const ref=tx.collection(collections.shopping).doc(id)
      check(date===chinaDate(now()),'SHOPPING_DATE_CHANGED','采购日期已变，请重新预览缺料。')
      if(record) await ref.update({data:{extras:merged,atHome}})
      else await ref.set({data:{date,pairId:member.pairId,items:[],extras:merged,atHome}})
      if(added.length) await addActivity(tx,member,'shopping','add','补充采购 · '+added.join('、').slice(0,180))
      else await addActivity(tx,member,'shopping','update','更新了家里已有的食材')
      return {date,extras:merged,atHome,added,addedCount:added.length,changed:true}
    })
  }
}

module.exports={createMenuShopping}
