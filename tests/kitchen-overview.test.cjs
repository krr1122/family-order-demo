const test = require('node:test')
const assert = require('node:assert/strict')
const { COLLECTIONS, createService } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')

const DAY = '2026-12-03'
const RECIPES = [
  { _id: 'egg', name: '番茄炒蛋', ingredients: ['番茄', { name: '鸡蛋', amount: '2', unit: '个' }, '  油  '] },
  { _id: 'soup', name: '蛋汤', ingredients: ['鸡蛋', { name: '葱花' }, '油'] },
  { _id: 'rice', name: '米饭' },
  { _id: 'fish', name: '蒸鱼', ingredients: ['鲈鱼'] },
  { _id: 'tofu', name: '豆腐', ingredients: ['豆腐'] },
  { _id: 'fruit', name: '水果', ingredients: ['苹果', '香蕉'] },
  { _id: 'noodles', name: '面条' }
]
const EMPTY_MEALS = [
  { mealType: 'breakfast', confirmedDishes: [], draftOrders: [] },
  { mealType: 'dinner', confirmedDishes: [], draftOrders: [] }
]

function setup() {
  let millis = Date.parse('2026-12-02T16:05:00.000Z')
  const db = simulatedDb()
  const serve = createService(db, { now: () => millis, log: { error() {} } })
  const call = async (user, action, payload) => {
    const result = await serve({ action, ...payload }, user)
    assert.equal(result.ok, true, JSON.stringify(result))
    const { ok, ...body } = result
    return body
  }
  async function pair(first, second, recipes = RECIPES) {
    const invite = await call(first, 'invite')
    const joined = await call(second, 'join', { code: invite.code })
    if (recipes.length) await call(first, 'seedDishes', { dishes: recipes })
    return joined.account.pairId
  }
  async function order(user, date, mealType, dishIds, confirmed = true) {
    let result
    for (const dishId of dishIds) result = await call(user, 'appendOrderDish', { date, mealType, dishId })
    if (confirmed) await call(user, 'confirmOrder', { orderId: result.data._id })
  }
  return {
    db, serve, call, pair, order,
    overview: (user, op, payload) => call(user, 'kitchenOverview', { op, ...payload }),
    favorite: (user, dishId, liked = true) => call(user, 'moments', { op: 'favorite', dishId, liked }),
    review: (user, dishId, rating) => call(user, 'moments', { op: 'review', dishId, rating }),
    setTime: (value) => { millis = Date.parse(value) }
  }
}

test('counts confirmed dishes once per China-calendar meal across members and excludes other pairs', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated')
  await f.order('one', '2026-11-05', 'dinner', ['soup'])
  await f.order('one', '2026-11-06', 'breakfast', ['egg', 'soup'])
  await f.order('two', '2026-11-06', 'lunch', ['egg'])
  await f.order('one', '2026-11-06', 'dinner', ['egg'])
  await f.order('two', DAY, 'dinner', ['egg'])
  await f.order('one', DAY, 'dinner', ['soup'], false)
  await f.order('one', '2026-12-04', 'dinner', ['soup'])
  await f.order('outsider', DAY, 'dinner', ['fish'])
  await f.review('one', 'egg', 1)
  const expected = {
    startDate: '2026-11-06',
    endDate: DAY,
    mostOrdered: [{ id: 'egg', name: '番茄炒蛋', count: 3 }, { id: 'soup', name: '蛋汤', count: 1 }],
    mostLiked: []
  }
  assert.deepEqual(await f.overview('one', 'ranking'), expected)
  assert.deepEqual(await f.overview('two', 'ranking', { pairId: 'pretend-elsewhere' }), expected)
})

test('likes count each member once using their latest positive or negative signal within 28 China days', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated')
  f.setTime('2026-11-05T15:59:59.999Z')
  await f.review('one', 'rice', 5)
  await f.favorite('two', 'rice')
  f.setTime('2026-11-05T16:00:00.000Z')
  await f.review('one', 'egg', 4)
  await f.favorite('two', 'egg')
  f.setTime('2026-11-06T00:00:00.000Z')
  await f.review('one', 'egg', 5)
  await f.favorite('one', 'fish')
  await f.review('one', 'tofu', 1)
  await f.favorite('one', 'fruit')
  f.setTime('2026-11-06T01:00:00.000Z')
  await f.review('one', 'egg', 3)
  await f.review('one', 'fish', 2)
  await f.favorite('one', 'tofu')
  await f.favorite('one', 'fruit', false)
  await f.review('outsider', 'fish', 5)
  f.setTime('2026-12-03T16:00:00.000Z')
  await f.review('two', 'fish', 5)
  f.setTime('2026-12-02T16:05:00.000Z')
  assert.deepEqual((await f.overview('one', 'ranking')).mostLiked, [
    { id: 'egg', name: '番茄炒蛋', count: 2 },
    { id: 'tofu', name: '豆腐', count: 1 }
  ])
})

test('ranking reads later pages and returns only the ten highest results', async () => {
  const f = setup()
  const recipes = Array.from({ length: 11 }, (_, i) => ({ _id: 'dish' + i, name: '菜' + i }))
  const pairId = await f.pair('one', 'two', recipes)
  for (const { _id: dishId } of recipes) await f.review('one', dishId, 4)
  await f.review('two', 'dish10', 5)
  for (let index = 0; index < 100; index++) {
    await f.db.collection('bubu_moments').doc('neutral-' + index).set({ data: {
      pairId, type: 'review', actorMemberId: 'cook', dishId: 'dish0', dishName: '菜0', rating: 3,
      createdAt: '2026-12-03T00:00:00.000Z'
    } })
  }
  const { mostLiked } = await f.overview('one', 'ranking')
  assert.equal(mostLiked.length, 10)
  assert.deepEqual(mostLiked[0], { id: 'dish10', name: '菜10', count: 2 })
  assert.equal(mostLiked.slice(1).every((item) => item.count === 1), true)
})

test('today shows assigned cook and separate drafts per person and meal, with no account identifiers', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated')
  await f.call('one', 'profile', { displayName: '小布' })
  await f.call('two', 'profile', { displayName: '小一' })
  const { account } = await f.call('two', 'status')
  await f.call('one', 'dailyCook', { op: 'set', date: DAY, memberId: account.memberId })
  await f.order('one', DAY, 'breakfast', ['egg', 'rice'])
  await f.order('two', DAY, 'lunch', ['fish'], false)
  await f.order('one', DAY, 'dinner', ['tofu'], false)
  await f.order('two', DAY, 'dinner', ['soup'])
  await f.order('two', DAY, 'snack', ['fruit'])
  await f.order('outsider', DAY, 'dinner', ['noodles'])
  await f.order('one', '2026-12-02', 'dinner', ['noodles'])
  await f.call('one', 'profile', { displayName: '新小布' })

  const today = await f.overview('one', 'today', { date: '2026-12-02' })
  assert.equal(today.date, DAY)
  assert.equal(today.cookName, '小一')
  assert.deepEqual(today.meals, [
    { mealType: 'breakfast', confirmedDishes: [{ id: 'egg', name: '番茄炒蛋' }, { id: 'rice', name: '米饭' }],
      draftOrders: [{ ownerName: '小一', mine: false, dishNames: ['蒸鱼'] }] },
    { mealType: 'dinner', confirmedDishes: [{ id: 'soup', name: '蛋汤' }],
      draftOrders: [{ ownerName: '新小布', mine: true, dishNames: ['豆腐'] }] },
    { mealType: 'snack', confirmedDishes: [{ id: 'fruit', name: '水果' }], draftOrders: [] }
  ])
  const partnerView = await f.overview('two', 'today')
  assert.deepEqual(partnerView.meals[0].draftOrders, [{ ownerName: '小一', mine: true, dishNames: ['蒸鱼'] }])
  assert.deepEqual(partnerView.meals[1].draftOrders, [{ ownerName: '新小布', mine: false, dishNames: ['豆腐'] }])
})

test('today reports unique unpicked ingredients and lists confirmed recipes with missing ingredient data', async () => {
  const f = setup()
  const pairId = await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated', [{ _id: 'foreign', name: '别家的菜', ingredients: ['外组食材'] }])
  await f.order('one', DAY, 'breakfast', ['egg', 'rice'])
  await f.order('two', DAY, 'dinner', ['soup', 'egg'])
  await f.order('one', DAY, 'dinner', ['fish'], false)
  await f.order('one', '2026-12-02', 'dinner', ['noodles'])
  await f.order('outsider', DAY, 'dinner', ['foreign'])
  await f.db.collection(COLLECTIONS.orders).doc('legacy-confirmed').set({ data: {
    pairId, date: DAY, mealType: 'breakfast', confirmed: true, creatorOpenId: 'one',
    dishes: [{ dishId: 'foreign', name: '历史旧菜' }]
  } })
  await f.call('one', 'menuShopping', { op: 'add', date: DAY, dishIds: ['egg'], names: ['鸡蛋'], haveNames: ['番茄'] })
  await f.call('two', 'menuShopping', { op: 'add', date: DAY, dishIds: ['fruit'], names: ['香蕉', '苹果'] })
  await f.call('two', 'shopping', { op: 'set', date: DAY, name: '鸡蛋', picked: true })
  await f.call('two', 'shopping', { op: 'set', date: DAY, name: '苹果', picked: true })
  const result = await f.overview('one', 'today')
  assert.deepEqual(result.missingIngredients.sort(), ['油', '葱花', '香蕉'])
  assert.deepEqual(result.unknownDishes.sort(), ['历史旧菜', '米饭'])
})

test('overview returns empty states only for paired members and rejects unsupported operations', async () => {
  const f = setup()
  await f.pair('one', 'two', [])
  const read = (openId, op) => f.serve({ action: 'kitchenOverview', op }, openId)
  assert.equal((await read('outsider', 'today')).code, 'NOT_PAIRED')
  assert.equal((await read('outsider', 'ranking')).code, 'NOT_PAIRED')
  assert.equal((await read('one', 'clear')).code, 'BAD_INPUT')
  assert.deepEqual(await f.overview('one', 'ranking'), { startDate: '2026-11-06', endDate: DAY, mostOrdered: [], mostLiked: [] })
  assert.deepEqual(await f.overview('one', 'today'), {
    date: DAY, cookName: '', meals: EMPTY_MEALS, missingIngredients: [], unknownDishes: []
  })
})
