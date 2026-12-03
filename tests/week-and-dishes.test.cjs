const assert = require('node:assert/strict')
const path = require('node:path')
const repo = process.cwd()
const tick = () => new Promise(setImmediate)
const item = { _id:'meal1', mealType:'breakfast', dishes:[{dishId:'d1', name:'番茄炒蛋',price:5.5}] }
const data = {}
const notices = []
let app, page
function onPage(file, mock) {
  app = mock
  global.getApp = () => app
  global.Page = p => { page = p; page.setData = (patch) => Object.assign(page.data, patch) }
  global.wx = { showToast: msg => notices.push(msg), showModal: opt => opt.success({confirm:true}),
    showLoading(){}, hideLoading(){}, stopPullDownRefresh(){} }
  require(path.join(repo, 'miniprogram/pages',file))
  return page
}
function base() {
  return {
    getAccount: () => ({pairId:'p', openId:'mine'}),
    canEnterKitchen: () => true,
    globalData: {cloudReady:true, db:null},
    getStorageSync: k => data[k],
    setStorageSync: (k,v) => {data[k]=v},
    sumOrderTotal: dishes => Math.round(dishes.reduce((s,d)=>s+(Number(d.price)||0),0)*10)/10,
    toFixed1: v => Math.round(v*10)/10
  }
}
;(async () => {
  const q = []
  const m = base()
  m.globalData.db = {
    command:{gte: start=>({and:end=>({start,end})}), lte: end=>end},
    collection(name) {
      const chain = {where(){return chain},orderBy(){return chain},limit(){return chain},get(){
        if(name==='notifications') return Promise.resolve({data:[]})
        return new Promise((resolve, reject) => q.push([resolve,reject]))
      }}
      return chain
    }
  }
  const calls = []
  m.coupleAction = async (...args) => { calls.push(args); throw Error('offline') }
  const week = onPage('weekly/weekly.js',m)
  week.buildWeek()
  const date = week.data.weekDays[0].date
  data.orders = [Object.assign({},item,{date}), Object.assign({},item,{_id:'prior',date:'2000-01-01'})]
  let promise = week.loadWeekOrders()
  q.shift()[0]({data:[]})
  await promise
  assert.deepEqual(data.orders.map(row=>row._id),['prior'])
  assert.equal(week.data.weeklyTotal,0)
  const oldLoad = week.loadWeekOrders()
  week.prevWeek()
  const start = week.data.weekDays[0].date
  q.pop()[0]({data:[{...item,date:start}]})
  await tick()
  q.pop()[0]({data:[{...item,date}]})
  await oldLoad
  assert.equal(week.data.weekDays[0].date,start)
  assert.equal(week.data.weeklyTotal,5.5)
  assert.equal(week.findDish({dishId:'d1',date:start,meal:'breakfast',orderId:'different'}),null)
  const erase = week.onDeleteDish({currentTarget:{dataset:{dishId:'d1',date:start,meal:'breakfast',orderId:'meal1'}}})
  await tick()
  q.shift()[0]({data:[{...item,date:start}]})
  await erase
  assert.deepEqual(calls,[['removeOrderDishes',{orderId:'meal1',dishIds:['d1']}]])
  assert.equal(notices.at(-1).title,'删除失败，请重试')
  assert.deepEqual(week.data.weekDays[0].breakfast.map(d=>d.dishId),['d1'])
  const manage = base()
  manage.globalData.db = {collection: () => ({doc: () => ({update: async () => {throw Error('offline')}})})}
  manage.decorateDishes = ds => ds.map(d=>({...d,fallbackImage:'/images/dishes/d1.jpg'}))
  manage.buildManageSections = ds => ds
  manage.fetchAllCloudDishes = async () => []
  manage.saveDishes = ds => {data.dishes=ds;return true}
  manage.buildDefaultDishes = () => [{_id:'d1'}]
  let restoreCalls=0
  manage.coupleAction = async (action,payload) => {
    assert.equal(action,'restoreDishes'); assert.deepEqual(payload.dishes,[{_id:'d1'}]); restoreCalls++
    return {created:1}
  }
  const dish = onPage('dish-manage/dish-manage.js',manage)
  data.dishes=[{_id:'d1',name:'d1',isActive:true}]
  dish.deleteDish({currentTarget:{dataset:{id:'d1',name:'d1'}}})
  await tick()
  assert.equal(data.dishes[0].isActive,true)
  assert.equal(notices.at(-1).title,'删除失败，请重试')
  await dish.loadDishes()
  assert.deepEqual(data.dishes,[])
  assert.deepEqual(dish.data.sections,[])
  await dish.initData()
  assert.equal(restoreCalls,1)
  assert.equal(notices.at(-1).title,'已恢复 1 道')
  console.log('PASS: empty authoritative refresh, request races, scoped cloud deletion failure, restore route')
})().catch(err=>{console.error(err);process.exitCode=1})
