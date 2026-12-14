// 周计划使用独立的库存副本，只为估算分配，不写入冰箱或订单。
(function(root,make){
  if(typeof module!=='undefined'&&module.exports)module.exports=make(require('./table-engine'))
  else root.WeekPlanner=make(root.Kaifan)
})(this,function(engine){
  'use strict'
  const food=engine.food
  const offset=(date,i)=>new Date(Date.parse(date+'T00:00:00Z')+86400000*i).toISOString().slice(0,10)
  const round=x=>Math.round(x*1000)/1000
  const meals={breakfast:'午餐',dinner:'晚餐'}
  function label(date,meal){
    return date.slice(5).replace('-','/')+' 周'+'日一二三四五六'[new Date(date+'T00:00:00Z').getUTCDay()]+' · '+meals[meal]
  }
  function inventory(form,rows){
    const stock=food.totals(form.have)
    for(const item of rows){
      const x=food.parse(item),entered=stock.get(x.name)
      if(entered&&entered.amount!==null)continue
      if(item.expired)stock.delete(x.name)
      else stock.set(x.name,{...x,expires:item.expires})
    }
    return stock
  }
  const key=dishes=>JSON.stringify(dishes.map(d=>d.name).sort())
  function generate(input,prior=null,change=-1){
    const {menu,start,form,mode='dinner',items=[]}=input
    const times=mode==='both'?['breakfast','dinner']:[mode]
    const stock=inventory(form,items),used=new Map(),last=new Map(),sets=new Map()
    const slots=[],missing=new Map(),verify=new Set(),unknown=new Set()
    const signature=d=>d.id||d.name
    const stamp=JSON.stringify([form,mode,start,items,menu.map(d=>[d._id,d.name,d.minutes,d.ingredients,d.recently,d.likes])])
    if(prior&&prior.stamp!==stamp)return {error:'配餐条件、冰箱或菜单有变，请重新生成一周。'}
    for(let i=0;i<7;i++)for(const meal of times){
      const date=offset(start,i),index=slots.length
      const slot={date,meal,label:label(date,meal),dishes:[],title:'待安排',minutes:0,index}
      const old=prior&&prior.slots[index]
      const fixed=old&&index!==change
      if(fixed&&!old.dishes.length){slots.push(slot);continue}
      const have=[],soon=[]
      for(const [name,r] of stock){
        if(r.expires && r.expires<date)continue
        if(r.amount!==null&&r.amount<=0)continue
        have.push(r.amount===null?name:{name,amount:String(r.amount),unit:r.unit})
        if(r.expires && r.expires<=offset(date,3))soon.push(name)
      }
      const target=old?key(old.dishes):''
      const selection=fixed?menu.filter(d=>old.dishes.some(x=>x.name===d.name)):menu
      const options={...form,have,soon,lock:'',skip:[],round:0,selection:''}
      const plan=engine.plan(selection,options,dishes=>{
        const pair=key(dishes)
        if(old && (fixed?pair!==target:pair===target))return null
        if(form.only){
          if(dishes.some(d=>d.estimated||d.unknown))return null
          const needs=food.totals(dishes.flatMap(d=>d.raw))
          for(const [name,n] of needs){
            const r=stock.get(name)
            if(!r||r.expires&&r.expires<date||n.amount===null||r.amount===null||r.unit!==n.unit||round(r.amount-n.amount)<0)return null
          }
        }
        let n=(sets.get(pair)||0)*110
        for(const d of dishes){
          const id=signature(d)
          n+=(used.get(id)||0)*55
          if(last.has(id)&&index-last.get(id)<=2)n+=100
        }
        return -n
      })
      if(plan.error){
        if(old)return {error:fixed?'换餐会使后续库存不足，保留原计划。':'没有其他符合条件的搭配，保留原计划。'}
        if(!form.only||!/凑不齐|没有合适的搭配/.test(plan.error))return {error:plan.error}
        slots.push(slot);continue
      }
      const needs=food.totals(plan.dishes.flatMap(d=>d.raw))
      const gaps=[]
      for(const [name,n] of needs){
        const stored=stock.get(name)
        const r=stored&&(!stored.expires||stored.expires>=date)?stored:null
        if(n.amount===null||r&&(r.amount===null||n.unit!==r.unit)){
          verify.add(name)
          gaps.push(name+'（核量）')
          if(r)stock.delete(name)
          continue
        }
        const taken=r?Math.min(r.amount,n.amount):0
        if(r)r.amount=round(r.amount-taken)
        const gap=round(n.amount-taken)
        if(gap>0){
          const id=JSON.stringify([name,n.unit])
          const row=missing.get(id)||{name,unit:n.unit,amount:0}
          row.amount=round(row.amount+gap)
          missing.set(id,row)
          gaps.push(name+' '+gap+n.unit)
        }
      }
      const repeated=[]
      for(const d of plan.dishes){
        const id=signature(d)
        if(used.has(id))repeated.push(d.name)
        used.set(id,(used.get(id)||0)+1);last.set(id,index)
        if(d.estimated||d.unknown)unknown.add(d.name)
      }
      const pair=key(plan.dishes)
      sets.set(pair,(sets.get(pair)||0)+1)
      const dishes=plan.dishes.map(d=>({id:d.id||'',name:d.name}))
      const notes=[]
      if(plan.priority.length)notes.push('临期优先 '+plan.priority.join('、'))
      if(repeated.length)notes.push('本周重复 '+repeated.join('、'))
      if(plan.dishes.some(d=>d.estimated||d.unknown))notes.push('配方待核对')
      slots.push({...slot,dishes,title:dishes.map(d=>d.name).join(' ＋ '),minutes:plan.minutes,
        note:notes.join(' · '),gap:gaps.join('、')})
    }
    const count=slots.filter(x=>x.dishes.length).length
    if(!count)return {error:'现有食材和用量不足，请补齐数量或关闭「只用现有主料」。'}
    const shopping=[...missing.values()].filter(r=>!verify.has(r.name)).map(r=>r.name+' '+r.amount+r.unit)
    const summary='已排 '+count+'/'+slots.length+' 餐 · '+used.size+' 道不同的菜'
    const shoppingText=shopping.join('、')||'暂无可量化缺口'
    const warning=[verify.size?'需核量：'+[...verify].join('、'):'',unknown.size?'需核实配方：'+[...unknown].join('、'):'',
      count<slots.length?'有餐次用量不足或无法核实，已留空。':''].filter(Boolean).join('。')
    return {start,mode,summary,slots,shoppingText,warning,stamp}
  }
  const text=plan=>['一二布布厨房 · '+plan.start+' 起',plan.summary,
    ...plan.slots.map(s=>s.label+'　'+s.title+(s.minutes?'（'+s.minutes+' 分钟）':'')),
    plan.shoppingText?'预计补买　'+plan.shoppingText:'',plan.warning].filter(Boolean).join('\n')
  return {generate,label,text,offset}
})
