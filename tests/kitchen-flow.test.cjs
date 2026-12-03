const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { simulatedDb } = require('./simulated-db.cjs')
const { createService } = require('../cloudfunctions/coupleHub/service')
const root = path.resolve(__dirname, '../miniprogram')
function phone(id, serve, demo = false) {
  const storage = new Map([['privacyAgreed', true], ['orders', [{ date: '1999-01-01', dishes: [] }]]])
  const toast = []
  const launches = []
  let app
  const wx = {
    getStorageSync: (key) => structuredClone(storage.get(key)),
    setStorageSync: (key, val) => storage.set(key, structuredClone(val)),
    removeStorageSync: (key) => storage.delete(key),
    reLaunch: ({ url, complete }) => { launches.push(url); if (complete) complete() },
    showToast: (options) => toast.push(options.title),
    getWindowInfo: () => ({ statusBarHeight: 20 }),
    stopPullDownRefresh() {},
    cloud: {
      init() {},
      async callFunction({ name, data }) {
        assert.equal(name, 'coupleHub')
        return { result: await serve(data, id) }
      }
    }
  }
  function evaluate(relative, globals) {
    const file = path.join(root, relative)
    let source = fs.readFileSync(file, 'utf8')
    if (relative === 'app.js') source = source.replace(/const CLOUD_ENV_ID = '.*'/, "const CLOUD_ENV_ID = '" + (demo ? '' : 'simulated-kitchen-test') + "'")
    vm.runInNewContext(source, { wx, getApp: () => app, require: createRequire(file), console, ...globals }, { filename: file })
  }
  evaluate('app.js', { App: definition => { app = definition } })
  app.onLaunch()
  const page = (name) => {
    let page
    evaluate('pages/' + name + '/' + name + '.js', { Page: definition => { page = definition } })
    page.setData = function (diff, callback) { Object.assign(this.data, diff); if (callback) callback.call(this) }
    return page
  }
  return { app, page, storage, toast, launches }
}
function dateString() {
  const now = new Date()
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
}
test('two simulated phones from app launch through menu, confirm, cooking, list and activity', async () => {
  const serve = createService(simulatedDb())
  const a = phone('cook-account', serve)
  const b = phone('order-account', serve)
  const outsider = phone('different-account', serve)
  assert.equal(outsider.app.canEnterKitchen(), false)
  assert.deepEqual(outsider.launches, ['/pages/home/home'])
  assert.equal(a.app.getStorageSync('orders'), undefined)
  await a.app.coupleAction('profile', { displayName: '布布' })
  await b.app.coupleAction('profile', { displayName: '一二' })
  const invite = await a.app.coupleAction('invite')
  await b.app.coupleAction('join', { code: invite.code })
  await a.app.coupleAction('status')
  await Promise.all([a.app.globalData.cloudSyncPromise, b.app.globalData.cloudSyncPromise])
  await b.app.coupleAction('dailyCook', { date: dateString(), op: 'set', memberId: b.app.getAccount().memberId })
  assert.equal((await a.app.coupleAction('dailyCook', { date: dateString(), op: 'get' })).assignment.displayName, '一二')
  await a.app.coupleAction('dailyCook', { date: dateString(), op: 'set', memberId: a.app.getAccount().memberId })
  assert.equal(b.app.getStorageSync('dishes').length, 22)
  const dish = b.app.getStorageSync('dishes').find(d => d.name === '番茄炒蛋')
  assert.ok(dish)
  await a.app.globalData.db.collection('dishes').doc(dish._id).update({ data: { ingredients: ['番茄', '鸡蛋'], price: 5 } })
  const menu = b.page('index')
  await menu.toggleFavorite({ currentTarget: { dataset: { id: dish._id } } })
  assert.equal(menu.data.favoriteIds[dish._id], true)
  assert.equal((await a.app.coupleAction('moments', { op: 'list' })).favorites[0].actorName, '一二')
  menu.setData({ pendingDish: { dishId: dish._id, name: dish.name }, pickerDate: dateString(), pickerMeal: 'breakfast' })
  await menu.confirmAddToOrder()
  assert.equal(b.app.getStorageSync('orders').length, 1)
  const cooking = a.page('cooking')
  await cooking.syncCooking()
  assert.equal(cooking.data.totalDishes, 0)
  assert.equal(cooking.data.cookName, '布布')
  const orders = b.page('order')
  orders.setData({ selectedDate: dateString(), today: dateString(), currentTab: 'breakfast' })
  await orders.loadTodayOrders()
  assert.equal(orders.data.pendingTotal, '5.00')
  await orders.confirmOrder()
  assert.equal(b.app.getStorageSync('orders')[0].confirmed, true)
  assert.equal(b.app.recentKitchenOrder().id, b.app.getStorageSync('orders')[0]._id)
  assert.equal(b.app.recentKitchenOrder().mealType, 'breakfast')
  assert.equal(a.app.recentKitchenOrder(), null)
  await cooking.syncCooking()
  assert.equal(cooking.data.totalDishes, 1)
  assert.equal(cooking.data.ingredients.length, 2)
  await cooking.changePicked('番茄')
  assert.equal((await b.app.coupleAction('shopping', { date: dateString(), op: 'get' })).picked['番茄'], true)
  const activities = (await b.app.coupleAction('activity')).items
  assert.ok(activities.some(e => e.actorName === '布布' && e.operation === 'pick'))
  assert.ok(activities.some(e => e.actorName === '一二' && e.operation === 'confirm'))
  assert.ok(activities.some(e => e.actorName === '布布' && e.entity === 'dailyCook' && e.operation === 'change'))
  assert.equal((await a.app.globalData.db.collection('notifications').where({ read: false }).get()).data.length, 1)
  await assert.rejects(outsider.app.coupleAction('activity'), { code: 'NOT_PAIRED' })
  const order = a.app.getStorageSync('orders')[0]
  await a.app.coupleAction('removeOrderDishes', { orderId: order._id, dishIds: [dish._id] })
  await orders.loadTodayOrders()
  assert.equal(orders.data.todayDishes.length, 0)
  assert.equal(b.app.getStorageSync('orders').length, 0)
  assert.equal(b.storage.get('orders')[0].date, '1999-01-01')
  b.app.clearSession()
  assert.equal(b.app.recentKitchenOrder(), null)
})
test('local demo initializes defaults and preserves custom pictures without syncing', () => {
  const { app } = phone('demo', () => assert.fail('Unexpected cloud call'), true)
  assert.equal(app.globalData.cloudConfigured, false)
  assert.equal(app.canEnterKitchen(), true)
  assert.equal(app.ensureLocalDishes().length, 22)
  const existing = { name: '番茄炒蛋', imageBase64: 'data:image/jpeg;base64,test' }
  app.saveDishes([existing])
  assert.equal(app.decorateDishes(app.getStorageSync('dishes'))[0].displayImage, existing.imageBase64)
  app.saveDishes([])
  assert.equal(app.ensureLocalDishes().length, 0)
})

test('leaving the mini program session cannot be undone by an old account response', async () => {
  let respond
  const { app, storage } = phone('owner', () => new Promise(resolve => { respond = resolve }))
  storage.set('coupleSignedInV2', true)
  const refresh = app.coupleAction('status')
  app.clearSession()
  respond({ ok: true, account: { openId: 'owner', paired: false } })
  await assert.rejects(refresh, { code: 'SESSION_CHANGED' })
  assert.equal(app.getAccount(), null)
  assert.equal(app.globalData.cloudReady, false)
  assert.equal(storage.get('coupleSignedInV2'), undefined)
})
