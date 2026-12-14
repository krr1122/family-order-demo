'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {createService}=require('../cloudfunctions/coupleHub/service')
const {simulatedDb}=require('./simulated-db.cjs')
const engine=require('../miniprogram/pages/assistant/table-engine')
const date='2026-12-12'
const recipes=[
  {_id:'egg',name:'番茄炒蛋',ingredients:['番茄',{name:'鸡蛋',amount:'2'}]},
  {_id:'pork',name:'青椒肉丝',ingredients:['青椒','猪肉']},
  {_id:'shrimp',name:'虾仁蒸蛋',ingredients:['鸡蛋','虾仁']},
  {_id:'beef',name:'凉拌牛肉',ingredients:['熟牛肉','黄瓜','蒜']},
  {_id:'drink',name:'酸奶',cuisine:'drink'}]
const text='今晚一二想吃酸甜，布布想吃肉，家里有番茄、鸡蛋、青椒，40分钟'
async function setup(){
  let now=Date.parse(date+'T09:00:00Z')
  const db=simulatedDb()
  let modelCalls=0
  const service=createService(db,{now:()=>now,log:{error(){}},
    assistantEnv:{BUBU_ASSISTANT_HMAC_KEY:'testing-only-'.repeat(4)},
    assistantModel:async()=>{modelCalls++;return {toolCall:{name:'plan_table',args:{a:'酸甜',b:'肉',minutes:'40',count:'2',apply:'yes',dishIds:['fake']}}}}})
  const call=(user,action,payload={})=>service({action,...payload},user)
  async function pair(a,b,dishes) {
    const {code}=await call(a,'invite')
    const joined=await call(b,'join',{code})
    assert(joined.ok)
    assert((await call(a,'seedDishes',{dishes})).ok)
    return joined.account.pairId
  }
  const pairId=await pair('one','two',recipes)
  await pair('outsider','four',[{_id:'hidden',name:'私房菜'}])
  const plan=()=>call('one','sharedMenu',{op:'planner'})
  const preview=(dishIds,extra={})=>call('one','assistant',{op:'prepareTable',dishIds,date,mealType:'dinner',...extra})
  const apply=(user,token)=>call(user,'assistant',{op:'apply',token})
  return {db,call,plan,preview,apply,pairId,advance:ms=>{now+=ms},modelCalls:()=>modelCalls}
}
test('聚合推荐严格限于当前家庭，双方喜好、低分和近期记录参与决策，不新建共享菜单',async()=>{
  const f=await setup()
  for(const who of ['one','two'])assert((await f.call(who,'moments',{op:'favorite',dishId:'pork',liked:true})).ok)
  await f.call('two','moments',{op:'review',dishId:'shrimp',rating:1})
  const order=await f.call('one','appendOrderDish',{date:'2026-12-11',mealType:'dinner',dishId:'beef'})
  await f.call('one','confirmOrder',{orderId:order.data._id})
  const before=structuredClone(f.db.dump())
  const {items}=await f.plan()
  assert.equal(items.find(d=>d._id==='pork').likes,2)
  assert.equal(items.find(d=>d._id==='beef').recently,true)
  assert(!items.some(d=>['drink','shrimp','hidden'].includes(d._id)))
  assert(!JSON.stringify(items).includes('openId'))
  assert.equal(engine.plan(items,{count:1}).dishes[0].id,'pork')
  assert(!engine.plan(items,{fresh:true,a:'牛肉'}).dishes.some(d=>d.id==='beef'))
  assert.deepEqual(f.db.dump(),before)
  assert.equal((await f.call('anon','sharedMenu',{op:'planner'})).ok,false)
})
test('配餐预览只认真实菜品，拒绝跨家庭、重复、错误日期和错误餐次',async()=>{
  const f=await setup()
  for(const ids of [[],['pork','hidden'],['pork','pork'],['pork','egg','beef'],[null]])assert.equal((await f.preview(ids)).ok,false)
  assert.equal((await f.preview(['pork'],{date:'2026-12-13'})).ok,false)
  assert.equal((await f.preview(['pork'],{mealType:'bad'})).ok,false)
})
test('确认令牌只属于本人，预览不写单，跨日失效',async()=>{
  const f=await setup()
  const snap=structuredClone(f.db.dump())
  const {proposal}=await f.preview(['pork','egg'])
  assert.deepEqual(f.db.dump(),snap)
  for(const actor of ['two','outsider']) assert.equal((await f.apply(actor,proposal.token)).ok,false)
  f.advance(86400000)
  assert.equal((await f.apply('one',proposal.token)).ok,false)
})
test('模型只填条件，不接受模型提供的操作或菜品 ID',async()=>{
  const f=await setup()
  const result=await f.call('one','assistant',{op:'chat',text:'今晚给咱俩张罗点酸甜的和肉菜',mealType:'dinner',smartTools:true,modelConsent:true,modelProvider:'deepseek-flash'})
  assert.deepEqual(result.panel,{name:'planner',fields:{a:'酸甜',b:'肉',time:40,count:2}})
  assert(!result.proposal)
})
function screen(f,local=false){
  let page,account=local?null:{paired:true,pairId:f.pairId,openId:'one',memberId:'cook'}
  const app={globalData:{cloudConfigured:!local},getAccount:()=>account,getStorageSync:k=>k==='dishes'?recipes:undefined,
    async coupleAction(action,payload){
      if(local)throw Error('local mode must not use cloud')
      const res=await f.call('one',action,payload)
      if(!res.ok)throw Object.assign(Error(res.message),{code:res.code})
      return res
    }}
  global.getApp=()=>app
  global.wx={pageScrollTo(){},setClipboardData(){}}
  global.Page=p=>{page=p;p.setData=(delta,done)=>{Object.assign(p.data,delta);if(done)done()}}
  const path=require('node:path')
  const pageDir=path.resolve(__dirname,'../miniprogram/pages/assistant')+path.sep
  for(const key of Object.keys(require.cache))if(key.startsWith(pageDir))delete require.cache[key]
  require('../miniprogram/pages/assistant/assistant')
  return {page,app,signout:()=>{account=null}}
}
test('真实页面调用模拟云函数，配餐到核对采购、点单、确认并进入本人草稿',async()=>{
  const f=await setup(),{page}=screen(f)
  await page.onShow()
  page.updateDraft(text);await page.send()
  const data=page.data
  assert.equal(data.tableResult.minutes,32)
  assert.equal(data.mealType,'dinner')
  assert.deepEqual(data.tableResult.buy,['猪肉'])
  assert.equal(f.modelCalls(),0)
  await page.shopTable()
  assert.equal(data.ingredientWanted,1)
  assert.deepEqual((await f.call('two','menuShopping',{op:'get'})).extras,[])
  await page.addMissingIngredients()
  const shopping=await f.call('two','menuShopping',{op:'get'})
  assert.deepEqual(shopping.extras,['猪肉'])
  assert(shopping.atHome.includes('鸡蛋'))
  page.closeIngredients()
  await page.previewTable()
  assert(data.proposal)
  await page.tableTalk('换第二道')
  assert(!data.proposal)
  assert(!data.tableResult.dishes.some(d=>d.id==='egg'))
  assert(data.tableResult.dishes.some(d=>d.id==='pork'))
  await page.tableTalk('就这桌')
  assert(data.proposal)
  const orders=user=>f.call(user,'data',{op:'get',collection:'orders',where:{creatorOpenId:user}})
  assert.deepEqual((await orders('one')).data,[])
  await page.confirmProposal()
  const mine=(await orders('one')).data
  assert.equal(mine.length,1)
  assert(!mine[0].confirmed)
  assert.equal(mine[0].dishes.length,2)
  assert.deepEqual((await orders('two')).data,[])
})
test('聪明模式选配餐工具后客户端自动读取实际菜单并计算',async()=>{
  const f=await setup(),{page}=screen(f)
  await page.onShow()
  page.updateDraft('今晚给咱俩张罗点酸甜的和肉菜')
  await page.send()
  assert.equal(f.modelCalls(),1)
  assert.equal(page.data.tableForm.b,'肉')
  assert(page.data.tableResult.dishes.every(x=>recipes.some(d=>d._id===x.id)))
  assert(!page.data.proposal)
})
test('本机体验无云端也能用，不能预览下单，过敏与时间条件均阻断不合适的推荐',async()=>{
  const {page}=screen({},true)
  await page.onShow()
  await page.tableTalk(text)
  assert.equal(page.data.tableResult.minutes,32)
  await page.previewTable()
  assert(!page.data.proposal)
  await page.tableTalk('我对花生过敏')
  assert(!page.data.tableResult)
  await page.planTable()
  assert.match(page.data.tableError,/过敏/)
  page.clearTable()
  await page.tableTalk('10分钟')
  assert(!page.data.tableResult)
})
test('断网时明确降级，无法查历史时不伪称避免重复',async()=>{
  const f=await setup(),{page,app}=screen(f)
  await page.onShow()
  app.coupleAction=async()=>{throw Error('offline')}
  await page.tableTalk(text)
  assert.match(page.data.tableStatus,/缓存/)
  assert(!page.data.tableDate)
  await page.tableTalk('近7天不重复')
  assert.match(page.data.tableError,/无法核对/)
})
test('身份改变后旧响应无法显示在新页面',async()=>{
  const f=await setup(),{page,signout,app}=screen(f)
  await page.onShow()
  let release
  app.coupleAction=()=>new Promise(resolve=>{release=resolve})
  const old=page.tableTalk(text)
  signout();await page.onShow()
  release({items:recipes,date})
  await old
  assert(!page.data.tableResult)
  assert.equal(page.data.tableForm.a,'')
})
test('不把未知馅料当作肉菜，对食材别名和限定时长按硬条件处理',()=>{
  const r=engine.plan([{_id:'j',name:'饺子'}],{a:'肉',count:1})
  assert.equal(r.missed,'肉')
  assert(engine.plan(recipes,{count:2,have:'鸡蛋、西红柿',only:true}).error)
  assert.deepEqual(engine.plan(recipes,{count:1,have:'鸡蛋、西红柿',only:true,time:12}).buy,[])
  assert(engine.plan(recipes,{count:1,have:'鸡蛋、西红柿',only:true,time:11}).error)
})
test('共享食材由用户主动合并；切换餐次会撤销待确认卡',async()=>{
  const f=await setup(),{page}=screen(f)
  const saved=await f.call('two','menuShopping',{op:'add',date,dishIds:['egg'],names:[],haveNames:['番茄','鸡蛋']})
  assert(saved.ok)
  await page.onShow()
  await page.loadPantry()
  assert(page.data.tableForm.have.includes('番茄'))
  await page.tableTalk('布布想吃肉，40分钟')
  await page.previewTable()
  assert(page.data.proposal)
  page.pickMeal({currentTarget:{dataset:{meal:'dinner'}}})
  assert(!page.data.proposal)
})
test('配餐视图的事件处理函数均可调用，新增资源都随源码交付',()=>{
  const fs=require('node:fs'),path=require('node:path')
  const {page}=screen({},true)
  const dir=path.join(__dirname,'../miniprogram/pages/assistant')
  const template=fs.readFileSync(path.join(dir,'table.wxml'),'utf8')
  for(const m of template.matchAll(/bind\w+="(\w+)"/g))assert.equal(typeof page[m[1]],'function',m[1])
  const photos=require('../miniprogram/config/dish-photos')
  for(const item of engine.demo)assert(fs.existsSync(path.join(dir,'../..',photos[item.name])))
})
