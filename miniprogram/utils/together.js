'use strict'
const wishes=[
  ['light','清淡点','清淡'],['meat','想吃肉','肉'],['soup','喝点汤','汤'],['sweet','酸甜口','酸甜'],
  ['egg','来点蛋','鸡蛋'],['rice','下饭菜','咸香'],['quick','快手菜','']
].map(([key,label,term])=>({key,label,term}))
const notes=[
  ['thanks','今天辛苦啦，抱抱你'],['wash','你掌勺，我洗碗'],['wait','等你回来一起开饭'],['miss','今天也好想你'],['rest','歇一会儿，今天我来']
].map(([key,label])=>({key,label}))
const replies=[['hug','抱抱你'],['heart','收到喜欢啦'],['yes','好呀，一起！']].map(([key,label])=>({key,label}))
const choice=(list,key)=>list.find(x=>x.key===key)||{key:'',label:'',term:''}
function letter(note){
  return {...choice(notes,note.value),answer:choice(replies,note.reply).label}
}
function fields(pair,meal,account){
  const first=choice(wishes,pair.me[meal].value),second=choice(wishes,pair.peer[meal].value)
  const mineIsB=account.displayName==='布布'||(account.displayName!=='一二'&&account.avatarChoice==='bubu')
  const [a,b]=mineIsB?[second,first]:[first,second]
  return {a:a.term,b:b.term,time:[a,b].some(x=>x.key==='quick')?20:40,
    labelA:mineIsB?account.partnerDisplayName:account.displayName,labelB:mineIsB?account.displayName:account.partnerDisplayName}
}
function present(board,key){
  const {today,pair,weekly,waiting,reminders}=board
  const meal=today.meals.find(m=>m.mealType===key)
  const confirmed=meal.confirmedDishes.map(d=>d.name)
  const drafts=meal.draftOrders.filter(o=>o.mine).flatMap(o=>o.dishNames)
  const peerDraft=meal.draftOrders.some(o=>!o.mine)
  const planned=board.planned.find(p=>p.meal===key)?.names||[]
  const mine=choice(wishes,pair.me[key].value),other=choice(wishes,pair.peer[key].value)
  let action='table',cta='帮我们配餐',title='这顿想吃什么？',state='还没定',detail='选选口味，布布用冰箱里的食材帮你们搭配。'
  if(planned.length){
    action='plan';cta='预览这餐';state='周计划 · 未点单';title=planned.join('、');detail='确认预览后才会存入你的点单草稿。'
  }
  if(confirmed.length){
    action='cook';cta='开始做菜';state='已确认';title=confirmed.join('、');detail='备料、跟做步骤和计时器都在做菜清单里。'
  }
  if(drafts.length){
    action='order';cta='核对点单';state='我的草稿';title=drafts.join('、')
    detail=confirmed.length?'已确认的菜另有 '+confirmed.join('、'):'这顿还没提交，核对后再给搭档看。'
  }
  if(peerDraft)detail='搭档还有草稿待确认。'+(drafts.length||confirmed.length?detail:'你也可以单独选菜。')
  const weeklyTip=reminders.find(r=>r.target==='week')
  const weekText=weeklyTip?.text||(waiting?'等搭档核对':weekly?'已买齐':'从周菜单算缺料')
  return {board,mealCard:{action,cta,state,title,detail},myWish:mine,peerWish:other,
    myNote:letter(pair.me.note),peerNote:letter(pair.peer.note),weekText,
    shoppingText:today.missingIngredients.slice(0,4).join('、')+(today.missingIngredients.length>4?' 等':''),
    missing:today.missingIngredients,unknown:today.unknownDishes,
    fridgeText:reminders.filter(r=>r.target==='fridge').map(r=>r.text).join(' · ')||board.fridgeCount+' 项可用',
    dateLabel:Number(today.date.slice(5,7))+'月'+Number(today.date.slice(8))+'日 · 周'+'日一二三四五六'[new Date(today.date+'T00:00:00Z').getUTCDay()]}
}
module.exports={wishes,notes,replies,fields,present}
