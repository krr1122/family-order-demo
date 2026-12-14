'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createRequire}=require('node:module')
const {createService}=require('../cloudfunctions/coupleHub/service')
const {simulatedDb}=require('./simulated-db.cjs')
const engine=require('../miniprogram/pages/assistant/table-engine')
const food=require('../miniprogram/utils/food')
const menu=require('../miniprogram/config/menu').dishes
const date='2026-12-12'
const table={mealType:'dinner',origin:'table'}
const recipes=[
  {_id:'s',name:'虾仁蒸蛋',ingredients:['虾仁 150g','鸡蛋 2个']},
  {_id:'t',name:'番茄炒蛋',ingredients:['西红柿 2个','鸡蛋 3个']},
  {_id:'p',name:'青椒肉丝',ingredients:['猪肉 300g','青椒 2个']},
  {_id:'u',name:'未知菜'},
  {_id:'n',name:'清炒上海青',ingredients:['上海青','蒜'],minutes:12}
]
async function kitchen(){
  const db=simulatedDb()
  const service=createService(db,{now:()=>Date.parse(date+'T09:00:00Z'),log:{error(){}}})
  const api=(who,action,payload={})=>service({action,...payload},who)
  const {code}=await api('a','invite')
  assert((await api('b','join',{code})).ok)
  assert((await api('a','seedDishes',{dishes:recipes})).ok)
  const request=(who,op,payload)=>api(who,'menuShopping',{op,...payload})
  const get=()=>request('b','get')
  async function prepare(who,id,scope=table){
    const args={dishIds:[id],...scope}
    const preview=await request(who,'preview',args)
    assert(preview.revision,JSON.stringify(preview))
    return (names,haveNames=[],actor=who)=>request(actor,'replaceTable',{date,...args,revision:preview.revision,names,haveNames})
  }
  async function sync(who,id,names,have,scope){
    const out=await (await prepare(who,id,scope))(names,have)
    assert(out.ok,JSON.stringify(out))
    return out
  }
  return {db,api,request,get,prepare,sync}
}
const parse=(text,form={})=>engine.turn({time:40,count:2,...form},null,text)
for(const no of ['不吃虾','吃不了虾','不能吃虾仁','吃不得虾','不碰海鲜','忌口虾、猪肉','不想吃海鲜']){
  test('双人口味冲突时排除 '+no,()=>{
    const a=parse('一二想吃虾仁蒸蛋，布布'+no+'，40分钟')
    assert(a.next.avoid)
    const r=engine.plan(menu,a.next)
    assert(r.error||r.dishes.every(d=>!d.words.includes('虾')))
  })
}
test('食材可用逗号、顿号、空格及和字列举',()=>{
  for(const have of ['西红柿，鸡蛋，青椒，猪肉','番茄、鸡蛋、青椒、猪肉','番茄,鸡蛋,青椒和猪肉','番茄 鸡蛋 青椒 猪肉']){
    const form=parse('家里有'+have+'，只用家里的，40分钟').next
    const result=engine.plan(menu,form)
    assert.deepEqual(result.buy,[])
    assert.deepEqual(result.dishes.map(d=>d.name),['青椒肉丝','番茄炒蛋'])
  }
})
test('过敏暂停，简短不明限制不能被时间指令覆盖，继续对话保留忌口',()=>{
  assert.match(parse('布布对花生过敏，30分钟').error,/过敏/)
  assert.match(parse('乳糖不耐受，30分钟').error,/暂停/)
  assert(parse('鸡肉别放，30分钟').blocked)
  const f=parse('一二想吃青椒肉丝，布布吃不了辣，40分钟').next
  const next=engine.turn(f,null,'家里还有猪肉').next
  assert.equal(next.avoid,'辣')
  assert(!engine.plan(menu,next).dishes.some(d=>d.name==='青椒肉丝'))
})
test('前后端解析器一致，保留原数量提示，匹配按名称，熟牛肉和牛肉不混用',()=>{
  assert.deepEqual(fs.readFileSync(require.resolve('../miniprogram/utils/food')),fs.readFileSync(require.resolve('../cloudfunctions/coupleHub/food')))
  assert.equal(food.key('西红柿 2个'),'番茄')
  assert.notEqual(food.key('熟牛肉'),food.key('牛肉'))
  assert.notEqual(food.key('鸡蛋'),food.key('鹌鹑蛋'))
  assert.equal(food.line({name:'鸡蛋',quantity:'3',unit:'个'}),'鸡蛋 3 个')
  const p=engine.plan([recipes[2]],{count:1,have:'猪肉、青椒'})
  assert.deepEqual(p.buy,[])
  assert.deepEqual(p.verify,['猪肉','青椒'])
})
test('相同主料跨菜相加，单位换算后按实际差额提示',()=>{
  const p=engine.plan(recipes.slice(0,2),{count:2,have:'虾仁 0.15kg，鸡蛋 3枚，番茄 2个'})
  assert.deepEqual(p.buy,['鸡蛋'])
  assert(p.verify.includes('鸡蛋'))
  const r=engine.plan(recipes.slice(0,2),{count:2,have:'虾仁 0.15kg，鸡蛋 3个，番茄 2个'})
  assert.equal(r.buyLabel,'鸡蛋（还差 2个）')
  assert.equal(engine.plan([recipes[2]],{time:30,count:1,have:'猪肉 200g、青椒 2个'}).buyLabel,'猪肉（还差 100克）')
  assert(engine.plan([recipes[2]],{count:1,only:true,have:'猪肉0.2kg、青椒2个'}).error)
})
test('新厨房 22 项参考菜单都有主料和时长，生成后不与模板共用数组',()=>{
  const file=path.resolve(__dirname,'../miniprogram/app.js')
  let app
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{App:a=>{app=a},require:createRequire(file)})
  app.globalData={defaultDishes:{dishes:menu}}
  const rows=app.buildDefaultDishes()
  assert.equal(rows.length,22)
  assert(rows.every(x=>x.ingredients.length&&x.minutes>0))
  assert.notEqual(rows[0].ingredients,menu[0].ingredients)
})
test('编辑页保存自定义时长并拒绝非法输入，同名参考不覆盖已填食材',async()=>{
  const file=path.resolve(__dirname,'../miniprogram/pages/dish-edit/dish-edit.js')
  let page,saved
  const app={globalData:{privacyAgreed:true,defaultDishes:{dishes:menu}},food,canEnterKitchen:()=>true,
    getStorageSync:()=>[],saveDishes:rows=>{saved=rows;return true}}
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{getApp:()=>app,Page:p=>{page=p},setTimeout:f=>f(),console,
    wx:{showToast(){},navigateBack(){},setNavigationBarTitle(){}}})
  page.setData=patch=>Object.assign(page.data,patch)
  page.checkContentSecurity=async()=>true
  page.setData({name:'番茄炒蛋',ingredientsText:'鸡蛋 3个'})
  page.fillRecipeDefaults()
  assert.equal(page.data.ingredientsText,'鸡蛋 3个')
  assert.equal(page.data.minutes,'12')
  page.setData({name:'清炒上海青',ingredientsText:'上海青\n蒜'})
  for(const v of ['-1','1.5','0','1441','abc']){page.onMinutesInput({detail:{value:v}});await page.saveDish();assert(!saved)}
  page.onMinutesInput({detail:{value:'15'}})
  await page.saveDish()
  assert.equal(saved[0].minutes,15)
})
test('云端新增、修改分钟数后限时筛选生效，0 表示未填',async()=>{
  const {api}=await kitchen()
  const change=minutes=>api('a','data',{op:'update',collection:'dishes',id:'n',data:{minutes}})
  const dish=async()=> (await api('b','sharedMenu',{op:'planner'})).items.find(x=>x._id==='n')
  assert.equal(engine.plan([await dish()],{count:1,time:12}).minutes,12)
  for(const n of [-1,4.5,1441,'12'])assert(!(await change(n)).ok)
  assert((await change(20)).ok)
  assert(engine.plan([await dish()],{count:1,time:15}).error)
  assert.equal(engine.plan([await dish()],{count:1,time:20}).minutes,20)
  assert((await change(0)).ok)
  assert(engine.plan([await dish()],{count:1,time:20}).error)
})
test('换掉虾仁蒸蛋后只剩番茄，旧采购预览不会写入，已购状态保留',async()=>{
  const f=await kitchen()
  await f.sync('a','s',['虾仁'],['鸡蛋'])
  const commit=await f.prepare('a','t')
  assert.deepEqual((await f.get()).extras,['虾仁'])
  await f.api('a','shopping',{op:'set',date,name:'鸡蛋',picked:true})
  const r=await commit(['番茄'],['鸡蛋'])
  assert.deepEqual(r.removed,['虾仁'])
  assert.deepEqual((await f.get()).extras,['番茄'])
  assert((await f.api('b','shopping',{op:'get',date})).picked['鸡蛋'])
})
test('搭档、同人午餐、手动和共享菜单各自保留采购需求',async()=>{
  for(const origin of ['partner','lunch','manual','shared']){
    const f=await kitchen()
    await f.sync('a','s',['虾仁'],['鸡蛋'])
    if(origin==='partner')await f.sync('b','s',['虾仁'],['鸡蛋'])
    if(origin==='lunch')await f.sync('a','s',['虾仁'],['鸡蛋'],{...table,mealType:'breakfast'})
    if(origin==='shared')await f.sync('a','s',['虾仁'],['鸡蛋'],{...table,origin:'shared'})
    if(origin==='manual')assert((await f.request('a','add',{date,dishIds:['s'],names:['虾仁']})).ok)
    await f.sync('a','t',['番茄'],['鸡蛋'])
    assert.deepEqual(new Set((await f.get()).extras),new Set(['虾仁','番茄']),origin)
  }
})
test('并发更新、跨账号复用预览和食材变化均需重新核对',async()=>{
  const f=await kitchen()
  const commit=await f.prepare('a','s')
  assert.equal((await commit(['虾仁'],['鸡蛋'],'b')).code,'STALE_TABLE')
  await f.sync('b','t',['番茄'],['鸡蛋'])
  assert.equal((await commit(['虾仁'],['鸡蛋'])).code,'STALE_TABLE')
  const next=await f.prepare('a','s')
  await f.api('a','data',{op:'update',collection:'dishes',id:'s',data:{ingredients:['虾仁 500g','鸡蛋']}})
  assert.equal((await next(['虾仁'],['鸡蛋'])).code,'STALE_TABLE')
  assert.deepEqual((await f.get()).extras,['番茄'])
})
test('采购预览兼容历史文字，单位不混入名称，缺配方不替换上次清单',async()=>{
  const f=await kitchen()
  const preview=await f.request('a','preview',{dishIds:['t']})
  assert.deepEqual(preview.ingredients,[{name:'番茄',detail:'2 个'},{name:'鸡蛋',detail:'3 个'}])
  await f.sync('a','p',['猪肉','青椒'],[])
  const r=await f.request('a','preview',{...table,dishIds:['s','u']})
  const post=await f.request('a','replaceTable',{...table,date,dishIds:['s','u'],revision:r.revision,names:['虾仁','鸡蛋']})
  assert.equal(post.code,'INCOMPLETE_TABLE')
  assert.deepEqual((await f.get()).extras,['猪肉','青椒'])
})
