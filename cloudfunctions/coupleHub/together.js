'use strict'
// 当天的碰头信息只保留一份。每个角色分餐次独立计版，互相回应以纸条版本为准。
const choices={
  wish:['','light','meat','soup','sweet','egg','rice','quick'],
  note:['','thanks','wash','wait','miss','rest'],
  reply:['heart','hug','yes']
}
const chinaDay=ms=>new Date(ms+28800000).toISOString().slice(0,10)
const blank=()=>({breakfast:{value:'',revision:0},dinner:{value:'',revision:0},note:{value:'',revision:0,reply:''}})
function createTogether({db,withTransaction,collections,now,memberOf,recordKey,fetchDoc,invalid,check}){
  const fresh=ok=>check(ok,'TOGETHER_STALE','今天的安排有变化，请刷新再试。')
  async function operation(handle,event,openId){
    const m=await memberOf(handle,openId)
    const key=recordKey(m.pairId,'together','current')
    const saved=await fetchDoc(handle,collections.sharedMenus,key)
    fresh(!saved||saved.pairId===m.pairId&&saved.kind==='together')
    const date=chinaDay(now())
    const people=saved?.date===date?saved.people:{order:blank(),cook:blank()}
    const me=people[m.role],peer=people[m.role==='cook'?'order':'cook']
    const view=()=>({date,me,peer})
    if(event.op==='get')return view()
    fresh(event.date===date)
    const wish=event.op==='wish'
    const value=wish?event.wish:event.value
    invalid(choices[event.op].includes(value)&&Number.isSafeInteger(event.revision))
    if(wish)invalid(['breakfast','dinner'].includes(event.meal))
    const target=event.op==='reply'?peer.note:wish?me[event.meal]:me.note
    fresh(event.revision===target.revision)
    if(event.op==='reply'){
      fresh(!!target.value)
      if(target.reply===value)return view()
      fresh(!target.reply)
      target.reply=value
    }else{
      if(target.value===value)return view()
      target.value=value
      target.revision++
      if(!wish)target.reply=''
    }
    fresh(chinaDay(now())===date)
    const data={kind:'together',pairId:m.pairId,date,people}
    await handle.collection(collections.sharedMenus).doc(key).set({data})
    return view()
  }
  return (event,openId)=>{
    invalid(['get','wish','note','reply'].includes(event.op))
    return event.op==='get'?operation(db,event,openId):withTransaction(tx=>operation(tx,event,openId))
  }
}
module.exports={createTogether}
