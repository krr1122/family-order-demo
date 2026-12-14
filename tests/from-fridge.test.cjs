const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const {createRequire}=require('node:module')
const {simulatedDb}=require('./simulated-db.cjs')
const {phone,day,event,copy}=require('./phones.cjs')

// 通过真实云函数入口组织双端操作，独立模拟微信身份、数据库和配置，不使用外部服务。
function entry(){
 const file=path.resolve(__dirname,'../cloudfunctions/coupleHub/index.js')
 const db=simulatedDb(),load=createRequire(file)
 let who
 const sdk={init(){},database:()=>db,getWXContext:()=>({OPENID:who,APPID:'demo'})}
 const api={}
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{
   exports:api,require:n=>n==='wx-server-sdk'?sdk:load(n),
   process:{env:{BUBU_ASSISTANT_HMAC_KEY:'only-simulated-'.repeat(4)}}
 },{filename:file})
 return (data,id)=>{who=id;return api.main(data)}
}
test('冰箱全流程 · 从微信云函数入口到双端配餐、采购冲突、确认点单、已购回读与重开',async()=>{
 const service=entry(),a=phone('a',service),b=phone('b',service)
 const {code}=await a.app.coupleAction('invite')
 await b.app.coupleAction('join',{code});await a.app.coupleAction('status')
 await Promise.all([a.app.globalData.cloudSyncPromise,b.app.globalData.cloudSyncPromise])
 const p=a.page('assistant'),q=b.page('assistant')
 await p.onShow();await q.onShow();await p.onReady();await q.onReady()
 p.toggleTable();q.toggleTable()
 await p.toggleFridge()
 const fill=(field,value)=>p.fridgeField(event({field},value))
 for(const [name,amount,unit] of [['青椒','2','个'],['猪肉','200','克']]){
   fill('fridgeName',name);fill('fridgeAmount',amount)
   fill('fridgeUnit',p.data.fridgeUnits.indexOf(unit))
   await p.saveFridge();assert.ok(!p.data.fridgeError,p.data.fridgeError)
 }
 q.useFridge(event({},true))
 q.typeTable(event({},'今晚一二想吃青椒肉丝，布布吃不了虾，只做一道，40分钟'))
 await q.submitTable()
 assert.equal(q.data.tableResult.dishes[0].name,'青椒肉丝')
 assert.match(q.data.tableResult.buyLabel,/100克/)
 await q.shopTable()
 p.editFridge(event({index:p.data.fridgeItems.findIndex(x=>x.name==='猪肉')}))
 fill('fridgeAmount','150');await p.saveFridge()
 await q.addMissingIngredients()
 assert.match(q.data.ingredientsError,/冰箱/)
 q.closeIngredients();await q.planTable();await q.shopTable()
 assert.match(q.data.ingredientRows.find(x=>!x.have).detail,/150克/)
 await q.addMissingIngredients();assert.ok(q.data.ingredientsNotice,q.data.ingredientsError);q.closeIngredients()
 const cook=a.page('cooking')
 await cook.syncCooking();assert.equal(cook.data.totalDishes,0)
 assert.deepEqual(copy(cook.data.ingredients.map(x=>x.name)),['猪肉'])
 await q.previewTable();assert.ok(q.data.proposal,q.data.error)
 await q.confirmProposal();await cook.syncCooking()
 assert.equal(cook.data.totalDishes,0)
 const order=b.page('order')
 order.setData({selectedDate:day(),today:day(),currentTab:'dinner'})
 await order.loadTodayOrders();await order.confirmOrder();await cook.syncCooking()
 assert.equal(cook.data.totalDishes,1)
 assert.equal(cook.data.meals[0].dishes[0].name,'青椒肉丝')
 await cook.changePicked('猪肉')
 const reboot=phone('b',service)
 await reboot.app.coupleAction('status');await reboot.app.globalData.cloudSyncPromise
 const c=reboot.page('cooking');await c.syncCooking()
 assert.equal(c.data.ingredients.find(x=>x.name==='猪肉').picked,true)
 assert.equal((await reboot.app.coupleAction('fridge',{op:'get'})).items.find(x=>x.name==='猪肉').amount,150)
})
