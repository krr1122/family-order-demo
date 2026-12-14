'use strict'
const app=getApp()
const planner=require('./week-engine')
const empty={weekPlan:null,weekNotice:'',weekError:'',weekConfirm:false,weekSaved:false,weekRevision:null}
const data={...empty,weekOpen:false,weekMode:'dinner',weekTypes:[
  {id:'breakfast',name:'午餐'},{id:'dinner',name:'晚餐'},{id:'both',name:'午晚餐'}
]}
const ready=p=>p._visible&&p.data.paired&&p.isCurrentAccount()&&!p.data.busy
const index=e=>Number(e.currentTarget.dataset.index)
function present(plan){
  const {stamp,...shown}=plan
  return shown
}
async function run(p,work){
  if(!ready(p))return
  const r=p.begin('week')
  if(!r)return
  p._pendingOrderPreview=false
  p.discardProposal(true)
  p.setData({tableOpen:true,weekOpen:true,weekConfirm:false,weekError:'',weekNotice:''})
  const current=()=>p.current(r)&&p._visible
  try{await work(current)}catch(e){
    if(current())p.setData({weekError:e.message||'请重新读取周菜单。'})
  }finally{p.finish(r)}
}
module.exports=function(displayProposal){
 const methods={
  resetWeek(){
    this._week=null
    if(this.data.weekPlan||this.data.weekError||this.data.weekNotice)this.setData({...empty})
  },
  openWeekBuy(){
    if(ready(this))wx.navigateTo({url:'/pages/week-buy/week-buy'})
  },
  quickWeek(){
    if(!ready(this))return
    this.discardProposal()
    this.resetWeek()
    this.setData({tableOpen:true,weekOpen:true,weekMode:'dinner'},()=>this.scrollToKitchen('#week-start'))
  },
  toggleWeek(){
    if(!ready(this))return
    this.discardProposal()
    this.setData({weekOpen:!this.data.weekOpen,weekConfirm:false})
  },
  chooseWeek(e){
    const mode=e.currentTarget.dataset.mode
    if(!ready(this)||!data.weekTypes.some(x=>x.id===mode))return
    this.discardProposal()
    this.resetWeek()
    this.setData({weekMode:mode})
  },
  generateWeek(){
    return run(this,async current=>{
      this.resetWeek()
      if(this.data.tableNeedsClarify)throw Error('请先填好共同避开的食材。')
      const {fridgeUse,tableForm,weekMode}=this.data
      const [menu,saved,stock]=await Promise.all([
        app.coupleAction('sharedMenu',{op:'planner',week:true}),
        app.coupleAction('week',{op:'get'}),
        fridgeUse?app.coupleAction('fridge',{op:'get'}):null
      ])
      if(!current())return
      if(!menu.date||menu.date!==saved.today||(stock&&menu.date!==stock.date))throw Error('日期已变化，请重新生成。')
      const input={start:menu.date,mode:weekMode,form:{...tableForm},menu:menu.items,items:stock?stock.items:[]}
      const plan=planner.generate(input)
      if(plan.error)throw Error(plan.error)
      const keys=new Map(menu.items.map(x=>[x._id,x.recipeKey]))
      this._week={input,plan,keys,revision:saved.revision,stock:stock?{fridgeRevision:stock.revision,fridgeDate:stock.date}:{}}
      this.setData({weekPlan:present(plan),weekNotice:'已生成草稿，尚未共享或点单。'})
      this.scrollToKitchen('#week-start')
    })
  },
  swapWeek(e){
    if(!ready(this)||!this.data.weekPlan||this.data.weekSaved||!this._week)return
    const state=this._week,at=index(e)
    if(!state.plan.slots[at])return
    this.discardProposal()
    const plan=planner.generate(state.input,state.plan,at)
    if(plan.error){this.setData({weekError:plan.error,weekConfirm:false,weekNotice:''});return}
    state.plan=plan
    this.setData({weekPlan:present(plan),weekRevision:null,weekNotice:'已重算后续余量和采购。变动尚未共享。',weekConfirm:false,weekError:''})
  },
  copyWeek(){
    if(ready(this)&&this.data.weekPlan)wx.setClipboardData({data:planner.text(this.data.weekPlan)})
  },
  cancelWeekSave(){if(ready(this))this.setData({weekConfirm:false})},
  saveWeek(){
    if(!ready(this)||!this.data.weekPlan||!this._week||this.data.weekSaved)return
    if(!this.data.weekConfirm){this.setData({weekConfirm:true,weekNotice:'',weekError:''});return}
    return run(this,async current=>{
      const {plan,revision,keys,stock}=this._week
      const slots=plan.slots.map(x=>x.dishes.map(d=>({id:d.id,key:keys.get(d.id)})))
      const saved=await app.coupleAction('week',{op:'save',mode:plan.mode,start:plan.start,slots,revision,...stock})
      if(!current())return
      this._week.revision=saved.revision
      this.setData({weekRevision:saved.revision,weekNotice:'已共享这份菜单。点单、采购和冰箱都未改动。'})
    })
  },
  readWeek(){
    return run(this,async current=>{
      const {plan,today,revision}=await app.coupleAction('week',{op:'get'})
      if(!current())return
      if(!plan)throw Error('还没有共享周菜单。生成草稿后可确认共享。')
      const seen=new Set()
      const slots=plan.slots.map((s,index)=>{
        s.dishes.forEach(d=>seen.add(d.name))
        return {...s,index,label:planner.label(s.date,s.meal),past:s.date<today,
          title:s.dishes.map(d=>d.name).join(' ＋ ')||'待安排'}
      })
      const summary='共享菜单 · '+seen.size+' 道不同的菜'
      this._week=null
      this.setData({weekMode:plan.mode,weekRevision:revision,weekPlan:{...plan,slots,summary},weekSaved:true,
        weekNotice:'这是上次共享的菜名和日期。请在点单前核对当前忌口与库存。'})
    })
  },
  orderWeek(e){
    if(!ready(this)||!this.data.weekPlan)return
    const slot=this.data.weekPlan.slots[index(e)]
    if(!slot||slot.past||!slot.dishes.length)return
    return run(this,async current=>{
      const result=await app.coupleAction('assistant',{op:'prepareWeek',...(this.data.weekRevision===null?{}:{weekRevision:this.data.weekRevision}),date:slot.date,mealType:slot.meal,
        dishIds:slot.dishes.map(d=>d.id),keys:slot.dishes.map(d=>d.key||this._week.keys.get(d.id))})
      if(!current())return
      const proposal=displayProposal(result.proposal,0)
      if(!proposal)throw Error(result.reply||'请重新核对这餐。')
      proposal.weekSlot=true
      this._pendingOrderPreview=true
      this.pushMessages(['assistant',result.reply])
      this.setData({proposal},()=>this.scrollToKitchen('#assistant-order-preview'))
    })
  }
 }
 return {data,methods}
}
