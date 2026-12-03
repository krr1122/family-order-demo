const test = require('node:test')
const assert = require('node:assert/strict')
const { createService } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')

const recipes = [
  { _id: 'apple', name: '苹果', price: 3, cuisine: 'fruit' },
  { _id: 'tomato', name: '番茄炒蛋', price: 5, cuisine: 'home' },
  { _id: 'beef', name: '土豆牛肉', price: 8, cuisine: 'home' },
  { _id: 'fish', name: '红烧鱼', price: 8, cuisine: 'home' },
  { _id: 'tofu', name: '煎豆腐', price: 6, cuisine: 'home' },
  { _id: 'eggplant', name: '蒸茄子', price: 6, cuisine: 'home' }
]
function setup() {
  let now = Date.parse('2026-12-03T11:00:00Z')
  const db = simulatedDb()
  const service = createService(db, { now: () => now, log: { error() {} } })
  const call = (openId, action, payload) => service({ action, ...payload }, openId)
  const pair = async (user, partner, dishes = recipes) => {
    const invite = await call(user, 'invite')
    assert.ok((await call(partner, 'join', { code: invite.code })).ok)
    if (dishes.length) assert.ok((await call(user, 'seedDishes', { dishes })).ok)
  }
  const shared = (id, op, payload) => call(id, 'sharedMenu', { op, ...payload })
  const moments = (id, op, payload) => call(id, 'moments', { op, ...payload })
  const orders = async (id) => (await call(id, 'data', { collection: 'orders', op: 'get', where: { creatorOpenId: id } })).data
  return { call, db, pair, shared, moments, orders, nextDay: () => { now += 86_400_000 } }
}
const dishIds = (r) => r.options.flatMap((item) => item.dishes.map((dish) => dish.id))

test('recommends both-loved items without recently repeated or explicitly low-rated items taking priority', async () => {
  const f = setup()
  await f.pair('one', 'two')
  assert.ok((await f.moments('one', 'favorite', { dishId: 'tomato', liked: true })).ok)
  assert.ok((await f.moments('two', 'review', { dishId: 'tomato', rating: 5 })).ok)
  await f.moments('two', 'favorite', { dishId: 'beef', liked: true })
  await f.moments('one', 'review', { dishId: 'beef', rating: 2 })
  const past = await f.call('one', 'appendOrderDish', { date: '2026-12-02', mealType: 'dinner', dishId: 'fish' })
  assert.ok((await f.call('one', 'confirmOrder', { orderId: past.data._id })).ok)
  const fromOne = await f.shared('one', 'get')
  const fromTwo = await f.shared('two', 'get')
  assert.ok(fromOne.ok, JSON.stringify(fromOne))
  assert.deepEqual(fromOne.options, fromTwo.options)
  assert.equal(fromOne.options[0].dishes[0].id, 'tomato')
  assert.match(fromOne.options[0].reason, /都收藏或给过好评/)
  assert.match(fromOne.options[0].reason, /7 天/)
  assert.equal(dishIds(fromOne).includes('beef'), false)
  assert.ok(dishIds(fromOne).indexOf('fish') > dishIds(fromOne).indexOf('tofu'))
})

test('multiple members independently heart the same menu; no isolation or date leak', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated', [recipes[0]])
  assert.equal((await f.shared('stranger', 'get')).code, 'NOT_PAIRED')
  const plan = await f.shared('one', 'get')
  assert.match(plan.options[0].reason, /记录还不足/)
  const optionId = plan.options[0].id
  await f.shared('outsider', 'get')
  assert.equal((await f.shared('outsider', 'heart', { optionId, liked: true })).code, 'NOT_FOUND')
  const first = await f.shared('one', 'heart', { optionId, liked: true })
  assert.equal(first.options[0].hearted, true)
  assert.equal(first.options[0].heartCount, 1)
  const second = await f.shared('two', 'heart', { optionId, liked: true })
  assert.equal(second.options[0].partnerHearted, true)
  assert.equal(second.options[0].heartCount, 2)
  const removed = await f.shared('one', 'heart', { optionId, liked: false })
  assert.equal(removed.options[0].heartCount, 1)
  f.nextDay()
  const tomorrow = await f.shared('one', 'get')
  assert.notEqual(tomorrow.date, plan.date)
  assert.equal(tomorrow.options[0].heartCount, 0)
  assert.equal((await f.shared('one', 'add', { date: plan.date, optionId, requestId: 'request-abcde' })).code, 'BAD_DATE')
})

test('adding is explicit, immutable recipe membership is server-checked, and stays own unconfirmed draft', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const result = await f.shared('one', 'get')
  assert.deepEqual(await f.orders('one'), [])
  const optionId = result.options[0].id
  const payload = { date: result.date, optionId, requestId: 'request-alpha' }
  const applied = await f.shared('one', 'add', { ...payload, dishIds: ['not-in-the-option'] })
  assert.ok(applied.ok, JSON.stringify(applied))
  assert.equal(applied.order.confirmed, false)
  assert.equal(applied.order.mealType, 'dinner')
  assert.deepEqual(applied.order.dishes.map((dish) => dish.dishId), result.options[0].dishes.map((dish) => dish.id))
  assert.deepEqual(await f.orders('two'), [])
  assert.equal((await f.shared('one', 'add', payload)).code, 'ASSISTANT_PLAN_USED')
  await f.call('one', 'confirmOrder', { orderId: applied.order._id })
  assert.equal((await f.shared('one', 'add', { ...payload, requestId: 'request-new' })).code, 'ALREADY_CONFIRMED')
  const removed = result.options[0].dishes[0].id
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: removed, data: { isActive: false } })
  assert.equal((await f.shared('two', 'add', { ...payload, requestId: 'request-three' })).code, 'NOT_FOUND')
  assert.deepEqual(await f.orders('two'), [])
  assert.equal((await f.shared('two', 'get')).options.some((option) => option.id === optionId), false)
})

test('empty menus do not freeze or fabricate suggestions', async () => {
  const f = setup()
  await f.pair('one', 'two', [])
  const cold = await f.shared('one', 'get')
  assert.ok(cold.ok)
  assert.deepEqual(cold.options, [])
  await f.call('one', 'seedDishes', { dishes: recipes })
  assert.ok((await f.shared('two', 'get')).options.length)
})

test('shared menu UI only writes after add tap and ignores an old couple scope result', async () => {
  const metro = require('../miniprogram/pages/assistant/shared-menu')
  const pending = []
  const calls = []
  const cached = []
  const scoped = (id) => ({ pairId: id, memberId: 'cook', openId: 'one', paired: true })
  let live = scoped('p1')
  const app = {
    getAccount: () => live, globalData: {},
    coupleAction(action, payload) {
      calls.push([action, payload])
      return new Promise((resolve) => pending.push(resolve))
    },
    cacheOrderResult: (value) => cached.push(value)
  }
  const oldApp = global.getApp, oldWx = global.wx
  global.getApp = () => app
  global.wx = { showToast() {} }
  try {
    const inst = {
      ...metro.methods, data: { ...metro.data, paired: true },
      _visible: true, _scope: 'p1|cook|one',
      setData(patch) { Object.assign(this.data, patch) }
    }
    const option = { id: 'fixture', dishes: [{ id: 'tomato', name: '番茄炒蛋' }] }
    const open = inst.openSharedMenu()
    pending.shift()({ date: '2026-12-03', options: [option] })
    await open
    assert.deepEqual(calls.map(([, op]) => op.op), ['get'])
    assert.equal(inst.data.sharedMenuOptions[0].dishNames, '番茄炒蛋')
    let ingredientIds
    inst.openIngredientsForDishes = (ids) => { ingredientIds = ids }
    inst.sharedMenuIngredients({ currentTarget: { dataset: { dishes: ['tomato'] } } })
    assert.deepEqual(ingredientIds, ['tomato'])
    const click = inst.addSharedMenuDraft({ currentTarget: { dataset: { id: option.id } } })
    assert.equal(calls.at(-1)[1].op, 'add')
    live = scoped('p2')
    pending.shift()({ order: { _id: 'from-old-pair' }, changed: true })
    await click
    assert.deepEqual(cached, [])
    assert.equal(app.globalData.needRefreshOrders, undefined)
  } finally {
    global.getApp = oldApp
    global.wx = oldWx
  }
})
