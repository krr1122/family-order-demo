'use strict'
const food=require('./food')
const {recipeKey}=require('./week')
const {createHash}=require('crypto')
const dateAt=ms=>new Date(ms+28800000).toISOString().slice(0,10)
const round=n=>Math.round(n*1000)/1000
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,32)

// 只汇总尚未过去的共享菜单。库存副本按实际用餐日依次分配，不读个人配餐草稿。
function balanceWeek(slots,recipes,items){
  const stock=food.totals(items)
  const expiry=new Map(items.map(x=>[food.key(x),x.expires]))
  const gaps=new Map()
  const unknown=new Set()
  const units=new Map()
  for(const slot of slots){
    const needs=food.totals(slot.dishes.flatMap(d=>recipes.get(d.id)))
    for(const [name,need] of needs){
      const row=stock.get(name)
      const usable=row&&(!expiry.get(name)||expiry.get(name)>=slot.date)
      const prior=units.get(name)
      if(!Number.isFinite(need.amount)||need.amount<=0||prior&&prior!==need.unit||
          usable&&(row.unit!==need.unit||!Number.isFinite(row.amount))){
        unknown.add(name)
      }
      units.set(name,need.unit)
      let gap=null
      if(!unknown.has(name)){
        const used=usable?Math.min(row.amount,need.amount):0
        if(usable)row.amount=round(row.amount-used)
        gap=round(need.amount-used)
        if(!gap)continue
      }
      const entry=gaps.get(name)||{name,unit:need.unit,amount:0,first:slot.date,uses:0}
      entry.uses++
      if(gap===null){entry.amount=null;entry.unit=''}
      else entry.amount=round(entry.amount+gap)
      gaps.set(name,entry)
    }
  }
  return Array.from(gaps.values()).map(x=>({...x,id:hash([x.name,x.unit]),picked:false}))
}
function createWeekBuy({db,withTransaction,now,fetchDoc,collections,memberOf,check,invalid,recordKey,addActivity}){
  const idFor=m=>recordKey(m.pairId,'weekBuy','current')
  async function read(handle,m){
    const get=(c,key)=>fetchDoc(handle,c,key)
    const [saved,week,fridge]=await Promise.all([
      get(collections.shopping,idFor(m)),
      get(collections.sharedMenus,recordKey(m.pairId,'week','current')),
      get(collections.shopping,recordKey(m.pairId,'fridge','stock'))
    ])
    for(const [doc,kind] of [[saved,'weekBuy'],[week,'week'],[fridge,'fridge']])
      check(!doc||doc.kind===kind&&doc.pairId===m.pairId,'BUY_UNAVAILABLE','暂时无法核对这份周采购。')
    const today=dateAt(now())
    const current=saved||{revision:0,pending:null,active:null}
    const source={today,week:week?.revision||0,fridge:fridge?.revision||0}
    return {current,week,fridge,source}
  }
  function view(state,m){
    const {current,source,week}=state
    function card(c){
      if(!c)return null
      return {rows:c.rows,start:c.start,end:c.end,count:c.count,mine:c.role===m.role,
        menuChanged:c.source.week!==source.week,
        outdated:!!c.purchaseChanged||c.source.week!==source.week||c.source.fridge!==source.fridge||c.source.today!==source.today}
    }
    return {today:source.today,revision:current.revision,active:card(current.active),pending:card(current.pending),
      hasMenu:!!week?.plan?.slots.some(s=>s.date>=source.today&&s.dishes.length)}
  }
  async function compute(handle,m,state){
    const {source,week,fridge,current}=state
    const slots=(week?.plan?.slots||[]).filter(s=>s.date>=source.today&&s.dishes.length)
    check(slots.length,'NO_WEEK','还没有今天或之后的共享餐次，请先共享一周菜单。')
    const keys=new Map(slots.flatMap(s=>s.dishes.map(d=>[d.id,d.key])))
    const recipes=new Map()
    await Promise.all(Array.from(keys,async([id,key])=>{
      const dish=await fetchDoc(handle,collections.dishes,recordKey(m.pairId,'dishes',id))
      check(dish&&dish.pairId===m.pairId&&dish.isActive!==false&&recipeKey(dish)===key,
        'BUY_RECIPE','菜品或配方已改变，请重新生成并共享周菜单。')
      const raw=dish.ingredients||[]
      check(raw.length&&raw.every(x=>food.key(x)),'BUY_INCOMPLETE','请补齐「'+dish.name+'」的食材，再重新共享周菜单。')
      recipes.set(id,raw)
    }))
    const rows=balanceWeek(slots,recipes,fridge?.rows||[])
    check(rows.length<=300,'BUY_SIZE','待买项超过 300 项，请缩小菜单范围。')
    const start=slots[0].date,end=slots[slots.length-1].date
    const digest=hash([m.pairId,source.today,source.week,source.fridge,rows.map(x=>[x.id,x.amount,x.first,x.uses])])
    const prior=current.active
    if(prior&&prior.end>=start)for(const r of rows){
      const old=prior.rows.find(x=>x.id===r.id&&x.picked)
      if(old)r.previous=old.amount===null?'已买过，数量待核对':('已买过 '+old.amount+old.unit)
    }
    return {start,end,count:slots.length,source,rows,digest}
  }
  return async function weekBuy(e,openId){
    invalid(['get','preview','submit','approve','return','pick'].includes(e.op))
    if(e.op==='get'||e.op==='preview'){
      const member=await memberOf(db,openId)
      const state=await read(db,member)
      const result=view(state,member)
      if(e.op==='preview'){
        check(!state.current.pending,'BUY_PENDING','请先完成或退回待核对的清单。')
        const {source,...preview}=await compute(db,member,state)
        result.preview=preview
      }
      return result
    }
    return withTransaction(async tx=>{
      const m=await memberOf(tx,openId)
      const state=await read(tx,m)
      const {current,source}=state
      check(current.revision===e.revision,'BUY_STALE','搭档刚更新了清单，请刷新后重新核对。')
      let {active,pending}=current
      let summary
      if(e.op==='submit'){
        check(!pending,'BUY_PENDING','请先处理待核对清单。')
        const next=await compute(tx,m,state)
        check(e.digest===next.digest,'BUY_STALE','菜单、日期或库存变化，请重新计算缺料。')
        invalid(Array.isArray(e.ids)&&e.ids.length>0&&e.ids.length<=300)
        const ids=new Set(e.ids)
        const rows=next.rows.filter(x=>ids.has(x.id))
        invalid(rows.length===e.ids.length)
        pending={...next,rows,role:m.role}
        summary='发起周采购核对，共 '+rows.length+' 项'
      }else if(e.op==='approve'){
        check(pending&&pending.role!==m.role,'BUY_PEER','请由发起人以外的搭档确认。')
        check(!pending.purchaseChanged,'BUY_STALE','已有采购进展，请退回后重新核对。')
        const latest=await compute(tx,m,state)
        check(latest.digest===pending.digest,'BUY_STALE','菜单、日期或库存变化，请退回后重新计算。')
        active=pending
        pending=null
        summary='确认周采购，共 '+active.rows.length+' 项'
      }else if(e.op==='return'){
        check(pending,'BUY_MISSING','没有待核对清单，请刷新。')
        summary=pending.role===m.role?'撤回周采购提议':'退回周采购提议'
        pending=null
      }else{
        check(active,'BUY_MISSING','尚无已确认的周采购清单。')
        const row=active.rows.find(r=>r.id===e.id)
        invalid(row&&typeof e.picked==='boolean')
        if(row.picked===e.picked)return view(state,m)
        row.picked=e.picked
        // 待确认期间如已有实际购买进展，旧提议需要退回重算。
        if(pending)pending.purchaseChanged=true
        summary=(e.picked?'周采购已买 · ':'周采购取消已买 · ')+row.name
      }
      check(source.today===dateAt(now()),'BUY_STALE','日期有变，请刷新后重试。')
      const data={kind:'weekBuy',pairId:m.pairId,revision:current.revision+1,active,pending}
      await tx.collection(collections.shopping).doc(idFor(m)).set({data})
      await addActivity(tx,m,'weekBuy',e.op,summary)
      return view({...state,current:data},m)
    })
  }
}
module.exports={createWeekBuy,balanceWeek}
