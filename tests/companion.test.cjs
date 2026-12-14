const {test}=require('node:test')
const assert=require('node:assert/strict')
const {kitchen,event,day,copy}=require('./phones.cjs')
async function ready(){
 const {a,b}=await kitchen()
 const names=['可乐鸡翅','番茄炒蛋']
 const ids=names.map(n=>a.app.getStorageSync('dishes').find(i=>i.name===n)._id)
 let id
 for(const dishId of ids)id=(await b.app.coupleAction('appendOrderDish',{date:day(),mealType:'dinner',dishId})).data._id
 const c=a.page('cooking')
 await c.syncCooking()
 assert.equal(c.data.totalDishes,0)
 await b.app.coupleAction('confirmOrder',{orderId:id})
 await c.onShow()
 return {c,a,b}
}
const click=i=>event({meal:'dinner',index:i})
test('从搭档确认的菜开始跟做，显示真实备料，切换菜保留步骤，切日收起',async()=>{
 const {c,a}=await ready()
 const orders=copy(a.app.getStorageSync('orders'))
 c.openGuide(click(0));assert.match(c.data.guide.ingredients,/鸡翅/)
 c.moveGuide(event({delta:1}));assert.equal(c.data.guide.index,1)
 c.openGuide(click(1));assert.equal(c.data.guide.index,0)
 c.openGuide(click(0));assert.equal(c.data.guide.index,1)
 c.switchDay(event({offset:1}));assert.equal(c.data.guide,null)
 assert.deepEqual(copy(a.app.getStorageSync('orders')),orders)
 c.onHide()
})
test('双菜计时暂停、跨后台重开、到点仅提醒一次、结束和会话隔离',async t=>{
 const {c,a}=await ready()
 let now=Date.now(),buzz=0
 t.mock.method(Date,'now',()=>now)
 a.wx.vibrateShort=()=>buzz++
 t.after(()=>c.onHide())
 c.openGuide(click(0));c.setMinutes(event({},'1'));c.startTimer();c.startTimer()
 c.openGuide(click(1));c.setMinutes(event({},'2'));c.startTimer()
 assert.equal(c.data.clocks.length,2)
 const key=c.data.clocks[1].key
 const op=action=>event({key,action})
 now+=10000;c.controlTimer(op('pause'));c.onHide()
 now+=60000
 const other=a.page('cooking');t.after(()=>other.onHide());await other.onShow()
 assert.equal(other.data.clocks[0].state,'due')
 assert.equal(other.data.clocks[1].time,'01:50')
 assert.equal(buzz,1)
 other.controlTimer(op('resume'));now+=1000;other.tickTimers()
 assert.equal(other.data.clocks[1].time,'01:49')
 other.controlTimer(op('stop'));assert.equal(other.data.clocks.length,1)
 assert.equal(buzz,1)
 a.app._sessionVersion++;other.tickTimers()
 assert.equal(other.data.clocks.length,0)
})
test('全部内置菜有参考步骤，陌生菜仅做通用流程',()=>{
 const {stepsFor}=require('../miniprogram/pages/cooking/guide')
 for(const d of require('../miniprogram/config/menu').dishes)assert.ok(stepsFor(d.name)?.length>=3,d.name)
 assert.equal(stepsFor('我的自创菜'),null)
})
