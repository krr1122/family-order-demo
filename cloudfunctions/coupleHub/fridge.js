'use strict'
const food=require('./food')
const DAY=86400000
const dateAt=ms=>new Date(ms+8*3600000).toISOString().slice(0,10)
const UNITS=['克','千克','斤','两','个','根','只','颗','枚','块','条','份','棵','把','瓣','片','盒','瓶','袋','包','罐','勺','杯','碗','张','段','朵','支','头','毫升','升','粒']
const MAX=80

// 在采购集合中使用独立的家庭文档，不按日期重建，也不混入每日清单。
function createFridge({db,withTransaction,memberOf,recordKey,fetchDoc,collections,check,invalid,validate,now,addActivity}){
  async function read(handle,member){
    const id=recordKey(member.pairId,'fridge','stock')
    const saved=await fetchDoc(handle,collections.shopping,id)
    check(!saved || (saved.pairId===member.pairId && saved.kind==='fridge' && Array.isArray(saved.rows)),
      'FRIDGE_UNAVAILABLE','暂时无法读取冰箱，请稍后重试。')
    return {id,rows:saved?saved.rows:[],revision:saved?saved.revision:0,date:dateAt(now())}
  }
  function view({rows,revision,date}){
    const items=rows.map(({name,amount,unit,expires})=>{
      const days=expires?(Date.parse(expires)-Date.parse(date))/DAY:null
      const status=days===null?'未设日期':days<0?'已过期':days===0?'今天到期':days<=3?days+' 天后到期':expires+' 到期'
      return {name,amount,unit,expires,status,expired:days!==null&&days<0,soon:days!==null&&days>=0&&days<=3}
    }).sort((a,b)=>(a.expires||'9999')<(b.expires||'9999')?-1:(a.expires||'9999')===(b.expires||'9999')?0:1)
    return {items,date,revision}
  }
  async function verifyStock(handle,member,event){
    if(event.fridgeRevision===undefined)return
    const snap=await read(handle,member)
    check(event.fridgeDate===snap.date&&event.fridgeRevision===snap.revision,
      'STALE_FRIDGE','冰箱或日期有变化，请重新配餐后核对采购。')
  }
  async function fridge(event,openId){
    if(event.op==='get')return view(await read(db,await memberOf(db,openId)))
    invalid(['add','edit','remove'].includes(event.op))
    return withTransaction(async tx=>{
      const member=await memberOf(tx,openId)
      const snap=await read(tx,member)
      check(event.revision===snap.revision&&event.date===snap.date,'STALE_FRIDGE','冰箱已更新或日期已变化，请刷新并核对后再操作。')
      const label=typeof event.name==='string'?event.name.trim():''
      check(/^[\u3400-\u9fffA-Za-z0-9]{1,24}$/.test(label)&&!/^\d+$/.test(label)&&food.parse(label).amount===null,
        'FRIDGE_NAME','食材名请单独填写，例如“鸡蛋”，用量填在数量栏。')
      const name=food.key(label)
      const rows=snap.rows.slice()
      const index=rows.findIndex(r=>r.name===name)
      if(event.op==='add'){
        check(index<0,'FRIDGE_EXISTS','已经有'+name+'，请点“改余量”填写剩余总量。')
        check(rows.length<MAX,'FRIDGE_FULL','冰箱最多记录 80 项，请先移除用完的食材。')
      }else check(index!==-1,'FRIDGE_MISSING','这项食材已不存在，请刷新冰箱。')
      if(event.op==='remove')rows.splice(index,1)
      else{
        const {amount,unit}=event
        check(typeof amount==='number' && amount>0 && amount<=100000 && /^\d+(?:\.\d{1,3})?$/.test(String(amount)) && UNITS.includes(unit),
          'FRIDGE_AMOUNT','数量应大于 0 且不超过 100000，最多三位小数，请选择单位。')
        const expires=event.expires===''?'':validate(event.expires,['date'])
        rows[index<0?rows.length:index]={name,amount,unit,expires}
      }
      const data={kind:'fridge',pairId:member.pairId,rows,revision:snap.revision+1}
      await tx.collection(collections.shopping).doc(snap.id).set({data})
      await addActivity(tx,member,'fridge',event.op,'冰箱 · '+({add:'放入',edit:'更新',remove:'移除'})[event.op]+name)
      return view({...data,date:snap.date})
    })
  }
  return {fridge,verifyStock}
}
module.exports={createFridge,UNITS}
