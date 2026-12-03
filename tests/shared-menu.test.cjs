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

test('swaps only the requested dish using current recorded ingredients and clears the changed option hearts', async () => {
  const f = setup()
  await f.pair('one', 'two', [
    ...recipes.map((dish) => ({
      ...dish,
      ingredients: dish._id === 'tofu' ? [{ name: '葱' }] : dish._id === 'beef' ? ['葱'] : []
    })),
    { _id: 'scallion', name: '葱香虾', cuisine: 'home' }
  ])
  await f.pair('outsider', 'unrelated', recipes)
  await f.shared('outsider', 'get')
  const plan = await f.shared('one', 'get')
  const original = plan.options.find((option) => option.dishes.every((dish) => dish.id !== 'tofu'))
  const target = original.dishes[0].id
  await f.shared('one', 'heart', { optionId: original.id, liked: true })
  await f.shared('two', 'heart', { optionId: original.id, liked: true })
  const before = await f.shared('two', 'get')
  await f.moments('one', 'review', { dishId: 'beef', rating: 1 })
  const input = { optionId: original.id, dishId: target, preference: 'ingredient', ingredient: ' 葱 ' }
  assert.equal((await f.shared('outsider', 'swap', input)).code, 'NOT_FOUND')
  const noMatch = await f.shared('two', 'swap', { ...input, ingredient: '葱香虾' })
  assert.equal(noMatch.code, 'NO_REPLACEMENT')
  assert.deepEqual((await f.shared('two', 'get')).options, before.options)

  const result = await f.shared('two', 'swap', input)
  assert.ok(result.ok, JSON.stringify(result))
  assert.notEqual(result.changedOptionId, original.id)
  const changed = result.options.find((option) => option.id === result.changedOptionId)
  assert.deepEqual(changed.dishes, [{ id: 'tofu', name: '煎豆腐' }, ...original.dishes.slice(1)])
  assert.equal(changed.heartCount, 0)
  assert.equal(changed.hearted, false)
  assert.equal(changed.partnerHearted, false)
  assert.equal(result.replacement.id, 'tofu')
  assert.match(result.replacement.reason, /已登记.*葱/)
  assert.deepEqual(result.options.filter((option) => option.id !== changed.id),
    before.options.filter((option) => option.id !== original.id))
  assert.deepEqual((await f.shared('one', 'get')).options.map((option) => option.id),
    result.options.map((option) => option.id))
  assert.equal((await f.shared('one', 'swap', input)).code, 'NOT_FOUND')
  assert.deepEqual(await f.orders('one'), [])
  assert.deepEqual(await f.orders('two'), [])
})

test('mild swaps require a recorded signal and disclose the basis', async () => {
  const f = setup()
  await f.pair('one', 'two', [
    { _id: 'unknown', name: '番茄汤' },
    { _id: 'spicy', name: '鸡翅', ingredients: ['小米辣'] },
    { _id: 'noted', name: '蒸蛋' },
    { _id: 'retired', name: '青菜', ingredients: ['小青菜'] }
  ])
  const plan = await f.shared('one', 'get')
  const original = plan.options.find((option) => option.dishes.every((dish) => dish.id !== 'noted'))
  const target = (original.dishes.find((dish) => dish.id === 'retired') || original.dishes[0]).id
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: 'retired', data: { isActive: false } })
  assert.ok((await f.call('two', 'cookNotes', { op: 'save', dishId: 'noted', text: '记得后放盐，不放辣椒。' })).ok)
  const result = await f.shared('one', 'swap', { optionId: original.id, dishId: target, preference: 'mild' })
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(result.replacement.id, 'noted')
  assert.match(result.replacement.reason, /备菜备注/)
})

test('named whole meals are shared across days and reuse resolves current names and prices into the caller draft', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outsider', 'unrelated', recipes)
  const plan = await f.shared('one', 'get')
  const [first, second] = plan.options
  const name = '周五快手晚餐'
  const save = await f.shared('one', 'save', { name: ' ' + name + ' ', optionId: first.id })
  assert.ok(save.ok, JSON.stringify(save))
  const [saved] = save.saved
  assert.deepEqual(saved, { id: saved.id, name, mealType: 'dinner', dishes: first.dishes })
  assert.deepEqual((await f.shared('two', 'save', { name, optionId: first.id })).saved, [saved])
  assert.equal((await f.shared('two', 'save', { name, optionId: second.id })).code, 'SAVED_MENU_NAME_TAKEN')
  assert.deepEqual((await f.shared('outsider', 'listSaved')).saved, [])
  f.nextDay()
  const { date } = await f.shared('two', 'listSaved')
  assert.notEqual(date, plan.date)
  assert.deepEqual((await f.shared('two', 'listSaved')).saved, [saved])
  assert.equal((await f.shared('two', 'previewSaved', { name: '周五' })).code, 'SAVED_MENU_NOT_FOUND')
  const initial = await f.shared('two', 'previewSaved', { name: '周五', allowPrefix: true })
  assert.deepEqual(initial.item, saved)
  const changedDish = first.dishes[0].id
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: changedDish, data: { name: '新名字', price: 35 } })
  const preview = await f.shared('two', 'previewSaved', { name })
  assert.equal(preview.item.dishes[0].name, '新名字')
  const request = { savedId: saved.id, date, requestId: 'saved-request-1' }
  assert.equal((await f.shared('outsider', 'addSaved', request)).code, 'SAVED_MENU_NOT_FOUND')
  const added = await f.shared('two', 'addSaved', request)
  assert.ok(added.ok, JSON.stringify(added))
  assert.equal(added.changed, true)
  assert.equal(added.order.confirmed, false)
  assert.equal(added.order.mealType, 'dinner')
  assert.equal(added.order.dishes[0].name, '新名字')
  assert.equal(added.order.dishes[0].price, 35)
  assert.equal(added.order.creatorOpenId, undefined)
  assert.deepEqual(await f.orders('one'), [])
  assert.equal((await f.orders('two')).length, 1)
  assert.equal((await f.shared('two', 'addSaved', request)).code, 'ASSISTANT_PLAN_USED')
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: changedDish, data: { isActive: false } })
  assert.equal((await f.shared('one', 'previewSaved', { name })).code, 'NOT_FOUND')
  assert.equal((await f.shared('one', 'addSaved', { ...request, requestId: 'saved-request-2' })).code, 'NOT_FOUND')
  assert.deepEqual(await f.orders('one'), [])
})

test('saves the deduplicated union of both members confirmed dishes for the selected meal', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const date = '2026-12-03'
  async function order(who, mealType, ids, confirm) {
    let data
    for (const dishId of ids) ({ data } = await f.call(who, 'appendOrderDish', { date, mealType, dishId }))
    if (confirm) assert.ok((await f.call(who, 'confirmOrder', { orderId: data._id })).ok)
  }
  assert.equal((await f.shared('one', 'save', { name: '周五午餐', mealType: 'breakfast' })).code, 'SAVED_MENU_EMPTY')
  await order('one', 'breakfast', ['tomato', 'beef'], true)
  await order('two', 'breakfast', ['tomato', 'fish'], true)
  await order('two', 'dinner', ['tofu'], false)
  const serialized = await f.shared('one', 'save', { name: '周五午餐', mealType: 'breakfast' })
  assert.ok(serialized.ok, JSON.stringify(serialized))
  const [saved] = serialized.saved
  assert.equal(saved.mealType, 'breakfast')
  assert.deepEqual(saved.dishes.map((dish) => dish.id).sort(), ['beef', 'fish', 'tomato'])
  const plan = await f.shared('one', 'get')
  assert.ok((await f.shared('one', 'save', { name: '周五晚餐', optionId: plan.options[0].id })).ok)
  assert.equal((await f.shared('two', 'previewSaved', { name: '周五', allowPrefix: true })).code, 'SAVED_MENU_AMBIGUOUS')
  assert.deepEqual((await f.shared('two', 'previewSaved', { name: '周五午餐', allowPrefix: true })).item, saved)
  assert.equal((await f.shared('two', 'save', { name: '周五草稿', mealType: 'dinner' })).code, 'SAVED_MENU_EMPTY')
})

test('swapping keeps data for other options but does not return an option containing a retired dish', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const plan = await f.shared('one', 'get')
  const [first, second] = plan.options
  const retired = second.dishes[0].id
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: retired, data: { isActive: false } })
  const result = await f.shared('one', 'swap', { optionId: first.id, dishId: first.dishes[0].id, preference: 'any' })
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(result.options.map(option => option.id), [result.changedOptionId])
  assert.equal(dishIds(result).includes(retired), false)
  await f.call('one', 'data', { collection: 'dishes', op: 'update', id: retired, data: { isActive: true } })
  const recovered = await f.shared('two', 'get')
  assert.deepEqual(recovered.options[1], second)
})

test('a mild-swap note mentioning a spicy substitute does not qualify', async () => {
  const f = setup()
  await f.pair('one', 'two', recipes.slice(0, 4))
  const plan = await f.shared('one', 'get')
  const [first, second] = plan.options
  const candidate = second.dishes[0].id
  assert.ok((await f.call('two', 'cookNotes', { op: 'save', dishId: candidate, text: '不放辣椒，改加辣酱。' })).ok)
  const input = { optionId: first.id, dishId: first.dishes[0].id, preference: 'mild' }
  assert.equal((await f.shared('one', 'swap', input)).code, 'NO_REPLACEMENT')
  assert.ok((await f.call('one', 'data', { collection: 'dishes', op: 'update', id: second.dishes[1].id,
    data: { ingredients: ['鸡蛋', '番茄'] } })).ok)
  const result = await f.shared('one', 'swap', input)
  assert.equal(result.replacement.id, second.dishes[1].id)
  assert.match(result.replacement.reason, /已登记的食材.*实际辣度/)
})
