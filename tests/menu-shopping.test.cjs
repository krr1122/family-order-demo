const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createService } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')

const today = '2026-12-03'
const tomorrow = '2026-12-04'
async function fixture() {
  let millis = Date.parse('2026-12-02T16:05:00Z')
  const serve = createService(simulatedDb(), { now: () => millis, log: { error() {} } })
  const call = (user, action, fields) => serve({ action, ...fields }, user)
  const extra = (user, op, fields) => call(user, 'menuShopping', { op, ...fields })
  async function pair(a, b, recipes) {
    const invite = await call(a, 'invite')
    assert.equal((await call(b, 'join', { code: invite.code })).ok, true)
    assert.equal((await call(a, 'seedDishes', { dishes: recipes })).ok, true)
  }
  await pair('one', 'two', [
    { _id: 'a', name: '番茄炒蛋', ingredients: [{ name: '鸡蛋', amount: '2', unit: '个' }, '番茄', '  番茄  '] },
    { _id: 'b', name: '蒸蛋', ingredients: [{ name: '鸡蛋', amount: '3', unit: '个' }, '葱花'] },
    { _id: 'no', name: '米饭' }
  ])
  await pair('three', 'four', [{ _id: 'foreign', name: '外部菜', ingredients: ['机密食材'] }])
  return { call, extra, setTime: (v) => { millis = Date.parse(v) } }
}

test('preview uses China today, active scoped dishes and registered amounts without calculating new amounts', async () => {
  const { extra } = await fixture()
  const result = await extra('one', 'preview', { dishIds: ['a', 'b', 'no', 'a'] })
  assert.equal(result.ok, true)
  assert.equal(result.date, today)
  assert.deepEqual(result.unknownDishes, ['米饭'])
  assert.deepEqual(result.ingredients, [
    { name: '鸡蛋', detail: '2 个；3 个' },
    { name: '番茄', detail: '' },
    { name: '葱花', detail: '' }
  ])
  assert.deepEqual((await extra('two','get')).extras, [])
  assert.equal((await extra('three','preview',{ dishIds:['a'] })).code,'SHOPPING_DISH_NOT_FOUND')
  assert.equal((await extra('one','preview',{ dishIds:['foreign'] })).code,'SHOPPING_DISH_NOT_FOUND')
  assert.equal((await extra('outsider','preview',{ dishIds:['a'] })).code,'NOT_PAIRED')
})

test('selected extras deduplicate across both members, preserve picked items through standard writes, and never leave the pair', async () => {
  const { call, extra } = await fixture()
  assert.equal((await call('one','shopping',{op:'set',date:today,name:'鸡蛋',picked:true})).ok,true)
  const result = await Promise.all([
    extra('one','add',{date:today,dishIds:['a'],names:['鸡蛋','番茄','鸡蛋']}),
    extra('two','add',{date:today,dishIds:['b'],names:['鸡蛋','葱花']})
  ])
  assert.deepEqual(result.map(v=>v.added),[['鸡蛋','番茄'],['葱花']])
  assert.equal((await extra('one','add',{date:today,dishIds:['a'],names:['鸡蛋']})).changed,false)
  assert.deepEqual((await extra('two','get',{date:today})).extras,['鸡蛋','番茄','葱花'])
  assert.deepEqual((await extra('three','get',{date:today})).extras,[])
  assert.deepEqual((await extra('two','get',{date:tomorrow})).extras,[])
  assert.equal((await call('two','shopping',{op:'get',date:today})).picked['鸡蛋'],true)
  await call('two','shopping',{op:'set',date:today,name:'番茄',picked:true})
  await call('one','shopping',{op:'clear',date:today})
  assert.deepEqual((await extra('one','get')).extras,['鸡蛋','番茄','葱花'])
  assert.deepEqual((await call('one','shopping',{op:'get',date:today})).picked,{})
  assert.ok((await call('two','activity')).items.some(x=>x.entity==='shopping'&&x.operation==='add'&&x.summary.includes('补充采购')))
})

test('revalidates exact selection, active dish and date before writing anything', async () => {
  const { call, extra, setTime } = await fixture()
  assert.equal((await extra('one','add',{date:today,dishIds:['a'],names:['鸡蛋','未登记配料']})).code,'SHOPPING_INGREDIENT_CHANGED')
  await call('one','data',{collection:'dishes',op:'update',id:'a',data:{isActive:false}})
  assert.equal((await extra('one','add',{date:today,dishIds:['a'],names:['鸡蛋']})).code,'SHOPPING_DISH_NOT_FOUND')
  setTime('2026-12-03T16:00:00Z')
  assert.equal((await extra('two','add',{date:today,dishIds:['b'],names:['鸡蛋']})).code,'SHOPPING_DATE_CHANGED')
  assert.deepEqual((await extra('one','get',{date:today})).extras,[])
})

test('cooking renders extras once with structured recipe ingredients and keeps shared checkboxes', async () => {
  const states=new Map()
  states.set('dishes', [{_id:'a', ingredients:[{name:'鸡蛋',amount:'2',unit:'个'},'番茄']}])
  const recipeOrder = {date:today,confirmed:true,mealType:'breakfast',dishes:[{dishId:'a',name:'炒蛋'}]}
  let picked={'鸡蛋':true}
  const fakeApp = {
    _sessionVersion:1,
    canEnterKitchen:()=>true,
    getStorageSync:key=>states.get(key),
    setStorageSync:(key,value)=>states.set(key,value),
    saveDishes:rows=>states.set('dishes',rows),
    fetchAllCloudDishes:async()=>states.get('dishes'),
    globalData: {
      cloudReady:true, cloudSyncPromise: Promise.resolve(),
      db:{collection:()=>({where:()=>({get:async()=>({data:[recipeOrder]})})})}
    },
    async coupleAction(action,value) {
      if(action==='dailyCook') return {}
      if(action==='menuShopping') return {extras:['鸡蛋','葱花'],atHome:['番茄']}
      if(action==='cookNotes') {
        assert.deepEqual([...value.dishIds],['a'])
        return {notes:[{dishId:'a',memberId:'order',displayName:'一二',text:'少油'}]}
      }
      assert.equal(action,'shopping')
      if(value.op==='set') picked={...picked,[value.name]:value.picked}
      return {picked}
    }
  }
  class FakeDate extends Date {
    constructor(...args) {super(...(args.length?args:['2026-12-03T08:10:00Z']))}
  }
  let page
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../miniprogram/pages/cooking/cooking.js'),'utf8'), {
    require:require('node:module').createRequire(path.resolve(__dirname,'../miniprogram/pages/cooking/cooking.js')),
    getApp:()=>fakeApp, Page:def=>{page=def}, Date:FakeDate
  })
  page.setData=diff=>Object.assign(page.data,diff)
  await page.syncCooking()
  assert.equal(page.data.ingredients.length,2)
  assert.equal(page.data.availableIngredientCount,1)
  assert.equal(page.data.ingredients.some(x=>x.name==='番茄'),false)
  assert.equal(page.data.meals[0].dishes[0].notes[0].displayName,'一二')
  assert.equal(page.data.meals[0].dishes[0].notes[0].text,'少油')
  const egg=page.data.ingredients.find(x=>x.name==='鸡蛋')
  assert.deepEqual({...egg},{name:'鸡蛋',count:1,extra:true,picked:true})
  await page.changePicked('葱花')
  assert.equal(picked['葱花'],true)
  assert.equal(page.data.ingredients.find(x=>x.name==='葱花').picked,true)
  fakeApp._sessionVersion=2
  page.refresh()
  assert.equal(page.data.ingredients.some(x=>x.name==='葱花'),false)
  assert.equal(page.data.meals[0].dishes[0].notes.length,0)
})

test('home availability survives shopping checkboxes, hides confirmed-order ingredients, and can be reversed', async () => {
  const { call, extra } = await fixture()
  assert.equal((await extra('one','add',{date:today,dishIds:['a'],names:['番茄'],haveNames:['鸡蛋']})).ok,true)
  const preview = await extra('two','preview',{dishIds:['a']})
  assert.deepEqual(preview.atHome,['鸡蛋'])
  assert.deepEqual((await extra('two','get')).extras,['番茄'])
  await call('two','shopping',{op:'set',date:today,name:'番茄',picked:true})
  assert.deepEqual((await extra('two','get')).atHome,['鸡蛋'])
  assert.deepEqual((await extra('three','get')).atHome,[])
  assert.equal((await extra('two','add',{date:today,dishIds:['a'],names:[],haveNames:['未登记配料']})).code,'SHOPPING_INGREDIENT_CHANGED')
  assert.equal((await extra('two','add',{date:today,dishIds:['a'],names:['鸡蛋'],haveNames:[]})).ok,true)
  assert.deepEqual((await extra('one','get')).atHome,[])
  assert.deepEqual((await extra('one','get')).extras,['番茄','鸡蛋'])
})
