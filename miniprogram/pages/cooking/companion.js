'use strict'
const {stepsFor}=require('./guide')
const storage='cookTimers'
function fmt(ms){
 const sec=Math.max(0,Math.ceil(ms/1000))
 return String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0')
}
const keyFor=(date,meal,d)=>JSON.stringify([date,meal,d.dishId||d.name])
module.exports=app=>({
 restoreTimers(){
   clearTimeout(this._alarm)
   this._alive=true
   if(this._cookSession!==app._sessionVersion){
     this._steps=new Map()
     this.setData({guide:null,timerError:''})
   }
   this._cookSession=app._sessionVersion
   const stored=app.getStorageSync(storage)
   this._timers=Array.isArray(stored)?stored.filter(t=>t&&typeof t.key==='string'&&Number.isFinite(t.end)&&Number.isFinite(t.left)):[]
   this.tickTimers()
 },
 onHide(){this._alive=false;clearTimeout(this._alarm)},
 onUnload(){this.onHide()},
 sameCook(){
   if(this._alive&&this._cookSession===app._sessionVersion)return true
   if(this._cookSession!==app._sessionVersion){
     this.onHide()
     this._timers=[]
     this.setData({clocks:[],guide:null,meals:[],ingredients:[],cookName:''})
   }
   return false
 },
 tickTimers(save=false){
   clearTimeout(this._alarm)
   if(!this.sameCook())return
   let ring=false,running=false
   const now=Date.now()
   const clocks=this._timers.map(t=>{
     const left=t.state==='paused'?t.left:t.end-now
     if(t.state==='running'&&left<=0){t.state='due';ring=true}
     if(t.state==='running')running=true
     return {key:t.key,label:t.label,state:t.state,time:fmt(left)}
   })
   if(save||ring){
     try{app.setStorageSync(storage,this._timers)}
     catch(_){this.setData({timerError:'本机未能保存计时，离开前请另设闹钟。'})}
   }
   this.setData({clocks})
   if(ring&&wx.vibrateShort)wx.vibrateShort({type:'heavy'})
   if(running)this._alarm=setTimeout(()=>this.tickTimers(),500)
 },
 guideFor(d,meal,date){
   const item=(app.getStorageSync('dishes')||[]).find(x=>x._id===d.dishId)
   const ingredients=((item&&item.ingredients)||[]).map(raw=>{
     if(typeof raw==='string')return raw
     const parsed=app.food.parse(raw)
     return [parsed.name,parsed.detail].filter(Boolean).join(' ')
   }).join('、')
   const key=keyFor(date,meal,d)
   const ref=stepsFor(d.name)
   const steps=ref||['核对下方已登记的食材和双方备注。','按你们自己的做法烹饪，需要时设置计时。','核对熟度和口味，准备上桌。']
   const index=Math.min(this._steps.get(key)||0,steps.length-1)
   return {key,meal,name:d.name,ingredients,notes:d.notes,reference:!!ref,steps,index}
 },
 reconcileGuide(meals,date){
   const g=this.data.guide
   if(!g||!this.sameCook())return
   const meal=meals.find(m=>m.key===g.meal)
   const d=meal&&meal.dishes.find(x=>keyFor(date,g.meal,x)===g.key)
   this.setData({guide:d?this.guideFor(d,g.meal,date):null})
 },
 openGuide(e){
   if(!this.sameCook())return
   const {meal,index}=e.currentTarget.dataset
   const m=this.data.meals.find(x=>x.key===meal)
   const dish=m&&m.dishes[index]
   if(!dish)return
   this.setData({guide:this.guideFor(dish,meal,this.data.dateText),timerMinutes:'5',timerError:''},()=>{
     if(wx.pageScrollTo)wx.pageScrollTo({selector:'#cook-guide',offsetTop:-16,duration:180})
   })
 },
 closeGuide(){this.setData({guide:null})},
 moveGuide(e){
   const g=this.data.guide
   if(!g||!this.sameCook())return
   const index=g.index+Number(e.currentTarget.dataset.delta)
   if(!g.steps[index])return
   this._steps.set(g.key,index)
   this.setData({guide:{...g,index}})
 },
 setMinutes(e){this.setData({timerMinutes:String(e.detail.value),timerError:''})},
 startTimer(){
   const g=this.data.guide
   if(!g||!this.sameCook())return
   const m=this.data.timerMinutes
   if(!/^[1-9]\d{0,2}$/.test(m))return this.setData({timerError:'请输入 1 到 999 的整数分钟。'})
   if(this._timers.some(t=>t.key===g.key))return this.setData({timerError:'这道菜已有计时啦，先结束旧计时再开始。'})
   this._timers.push({key:g.key,label:this.data.dateText.slice(5)+' '+(g.meal==='dinner'?'晚':'午')+' · '+g.name,state:'running',end:Date.now()+Number(m)*60000,left:0})
   this.setData({timerError:''})
   this.tickTimers(true)
 },
 controlTimer(e){
   if(!this.sameCook())return
   const {key,action}=e.currentTarget.dataset
   const t=this._timers.find(x=>x.key===key)
   if(!t)return
   const now=Date.now()
   if(action==='stop')this._timers=this._timers.filter(x=>x!==t)
   if(action==='pause'&&t.state==='running'&&t.end>now){t.state='paused';t.left=t.end-now}
   if(action==='resume'&&t.state==='paused'){t.state='running';t.end=now+t.left}
   this.setData({timerError:''})
   this.tickTimers(true)
 }
})
