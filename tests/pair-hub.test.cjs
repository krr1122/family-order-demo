const test = require('node:test')
const assert = require('node:assert/strict')
const { createService, COLLECTIONS } = require('../cloudfunctions/coupleHub/service')

const { simulatedDb } = require('./simulated-db.cjs')
function fixture() {
  const db = simulatedDb()
  let clock = Date.parse('2026-12-03T01:00:00Z')
  const cloudImageIds = []
  const service = createService(db, {
    now: () => clock,
    log: { error: () => {} },
    storageEnv: 'kitchen-test',
    getTempFileURL: async (files) => {
      cloudImageIds.push(...files)
      return { fileList: files.map(({ fileID }) => ({ fileID, status: 0, tempFileURL: 'https://test.example/signed' })) }
    }
  })
  const call = (openId, action, args) => service({ action, ...args }, openId)
  const pair = async (first = 'first', second = 'second') => {
    const invite = await call(first, 'invite')
    assert.ok(invite.ok)
    const join = await call(second, 'join', { code: invite.code })
    assert.ok(join.ok)
    return join.account.pairId
  }
  const data = (openId, collection, op, args) => call(openId, 'data', { collection, op, ...args })
  return { call, data, pair, db, cloudImageIds, pass: (ms) => { clock += ms } }
}
const recipes = [
  { _id: 'tomato', name: '番茄炒蛋', price: 3.1, ingredients: ['番茄', '鸡蛋'] },
  { _id: 'beef', name: '土豆牛肉', price: 8.6 }
]
const date = '2026-12-03'
const mealType = 'breakfast'

test('trusted identity; missing OAuth identity cannot use payload OpenID', async () => {
  const { call } = fixture()
  assert.equal((await call(undefined, 'status', { openId: 'spoof' })).code, 'NOT_LOGGED_IN')
  const { account } = await call('actual', 'status', { openId: 'spoof' })
  assert.deepEqual(account, { openId: 'actual', paired: false, role: null, pairId: null, partnerRole: null, memberId: null, displayName: '', partnerMemberId: null, partnerDisplayName: null })
})
test('invites rotate, expire, are one use and only one concurrent join wins', async () => {
  const { call, pass, db } = fixture()
  const retired = await call('first', 'invite')
  const expired = await call('first', 'invite')
  assert.equal((await call('second', 'join', { code: retired.code })).code, 'INVALID_INVITE')
  pass(86400001)
  assert.equal((await call('second', 'join', { code: expired.code })).code, 'INVALID_INVITE')
  const fresh = await call('first', 'invite')
  assert.match(fresh.code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/)
  assert.equal((await call('first', 'join', { code: fresh.code })).code, 'OWN_INVITE')
  const decorated = fresh.code.toLowerCase().match(/.{4}/g).join('-')
  const joined = await Promise.all(['second', 'third'].map((id) => call(id, 'join', { code: decorated })))
  assert.equal(joined.filter((r) => r.ok).length, 1)
  assert.equal(joined[0].account.role, 'order')
  assert.equal((await call('first', 'status')).account.pairId, joined[0].account.pairId)
  assert.equal((await call('first', 'invite')).code, 'ALREADY_PAIRED')
  assert.equal([...db.dump().values()].some((r) => JSON.stringify(r).includes(fresh.code)), false)
})
test('pair-scoped shared dishes, stable seeding, restore without replacement', async () => {
  const { call, data, pair } = fixture()
  const firstPair = await pair()
  await pair('third', 'fourth')
  assert.equal((await data('outsider', 'dishes', 'get')).code, 'NOT_PAIRED')
  const result = await call('first', 'seedDishes', { dishes: recipes })
  assert.equal(result.created, 2)
  assert.equal((await call('second', 'seedDishes', { dishes: recipes })).skipped, 2)
  assert.deepEqual((await data('third', 'dishes', 'get')).data, [])
  assert.equal((await data('third', 'dishes', 'get', { id: 'tomato' })).data, null)
  assert.equal((await data('third', 'dishes', 'get', { where: { pairId: firstPair } })).code, 'BAD_INPUT')
  assert.equal((await data('second', 'dishes', 'update', { id: 'tomato', data: { name: '重新配方', price: 3.5, pairId: 'not-allowed' } })).ok, true)
  assert.equal((await data('first', 'dishes', 'update', { id: 'tomato', data: { isActive: false } })).ok, true)
  assert.equal((await call('second', 'restoreDishes', { dishes: recipes })).restored, 1)
  const seen = (await data('first', 'dishes', 'get', { id: 'tomato' })).data
  assert.equal(seen.name, '重新配方')
  assert.equal(seen.isActive, true)
  assert.equal(seen.pairId, undefined)
})
test('atomic append, state transitions and notifications for the partner only', async () => {
  const { call, data, pair } = fixture()
  await pair()
  await pair('third', 'fourth')
  await call('first', 'seedDishes', { dishes: recipes })
  const [a, b] = await Promise.all(recipes.map((dish) =>
    call('second', 'appendOrderDish', { date, mealType, dishId: dish._id, price: 0 })))
  assert.equal(a.data._id, b.data._id)
  const id = a.data._id
  const filter = { where: { date: { gte: date, lte: date }, mealType }, limit: 100 }
  assert.equal((await data('third', 'orders', 'get', { id })).data, null)
  const shared = await data('first', 'orders', 'get', filter)
  assert.equal(shared.data.length, 1)
  const order = shared.data[0]
  assert.equal(order.dishes.length, 2)
  assert.equal(order.totalPrice, 11.7)
  assert.equal(order.creatorOpenId, 'second')
  assert.equal(order.creatorName, '成员二')
  assert.equal((await call('first', 'confirmOrder', { orderId: id })).code, 'NOT_OWN_ORDER')
  assert.equal((await call('first', 'removeOrderDishes', { orderId: id, dishIds: ['beef'] })).code, 'NOT_OWN_ORDER')
  const firstConfirm = await call('second', 'confirmOrder', { orderId: id })
  assert.equal(firstConfirm.data.confirmed, true)
  assert.equal((await call('second', 'confirmOrder', { orderId: id })).changed, false)
  assert.equal((await call('second', 'appendOrderDish', { date, mealType, dishId: 'beef' })).changed, false)
  assert.equal((await data('second', 'notifications', 'get')).data.length, 0)
  const notices = (await data('first', 'notifications', 'get', { where: { read: false } })).data
  assert.equal(notices.length, 1)
  assert.equal((await data('second', 'notifications', 'update', { id: notices[0]._id, data: { read: true } })).code, 'NOT_FOUND')
  assert.equal((await data('first', 'notifications', 'update', { id: notices[0]._id, data: { read: true } })).ok, true)
  assert.equal((await data('first', 'notifications', 'get', { where: { read: false } })).data.length, 0)
  const removed = await call('first', 'removeOrderDishes', { orderId: id, dishIds: ['beef'] })
  assert.equal(removed.data.totalPrice, 3.1)
  assert.equal(removed.data.confirmed, true)
  const reopened = await call('second', 'appendOrderDish', { date, mealType, dishId: 'beef' })
  assert.equal(reopened.reopened, true)
  assert.equal(reopened.data.confirmed, false)
  assert.equal((await call('second', 'cancelDraft', { orderId: id })).removed, true)
  assert.equal((await data('first', 'orders', 'get', filter)).data.length, 0)
  const activity = (await call('first', 'activity')).items
  assert.equal(activity.filter((item) => item.operation === 'confirm' && item.actorName === '成员二').length, 1)
  assert.equal(activity.filter((item) => item.operation === 'remove' && item.actorName === '成员一').length, 1)
  assert.deepEqual((await call('third', 'activity')).items.map((item) => item.operation), ['join'])
})
test('shopping check-off updates share one date between two accounts and remain isolated', async () => {
  const { call, pair } = fixture()
  await pair()
  await pair('third', 'fourth')
  await call('first', 'shopping', { date, op: 'set', name: '番茄', picked: true })
  await call('second', 'shopping', { date, op: 'set', name: '牛肉', picked: true })
  assert.deepEqual((await call('first', 'shopping', { date, op: 'get' })).picked, { 番茄: true, 牛肉: true })
  assert.deepEqual((await call('third', 'shopping', { date, op: 'get' })).picked, {})
  await call('second', 'shopping', { date, op: 'clear' })
  assert.deepEqual((await call('first', 'shopping', { date, op: 'get' })).picked, {})
  const actions = (await call('first', 'activity')).items
  assert.equal(actions.filter((item) => item.entity === 'shopping').length, 3)
})
test('dish upload IDs and URL signing cannot cross household or environment', async () => {
  const { call, pair, data, cloudImageIds } = fixture()
  const home = await pair()
  const otherHome = await pair('third', 'fourth')
  const id = `cloud://kitchen-test.kitchen-bucket/bubu-dishes/${home}/dish.png`
  const other = `cloud://kitchen-test.kitchen-bucket/bubu-dishes/${otherHome}/dish.png`
  const ext = `cloud://other-env.kitchen-bucket/bubu-dishes/${home}/dish.png`
  assert.equal((await data('first', 'dishes', 'set', { id: 'test', data: { name: '测试', imageFileId: id } })).ok, true)
  assert.equal((await data('first', 'dishes', 'update', { id: 'test', data: { imageFileId: other } })).code, 'BAD_INPUT')
  assert.equal((await call('second', 'dishImageUrls', { fileIds: [id] })).fileList[0].status, 0)
  assert.deepEqual(cloudImageIds, [{ fileID: id, maxAge: 900 }])
  assert.equal((await call('third', 'dishImageUrls', { fileIds: [id] })).code, 'BAD_INPUT')
  assert.equal((await call('first', 'dishImageUrls', { fileIds: [ext] })).code, 'BAD_INPUT')
})
test('seed can be repeated without resurrecting a manually removed menu entry', async () => {
  const { call, data, pair, db } = fixture()
  await pair()
  assert.equal((await call('first', 'seedDishes', { dishes: recipes })).ok, true)
  const key = [...db.dump().entries()].find(([, row]) => row.logicalId === 'tomato')[0]
  db.dump().delete(key) // emulate administrative cleanup, not a client operation
  assert.equal((await call('second', 'seedDishes', { dishes: recipes })).skipped, 2)
  assert.equal((await data('first', 'dishes', 'get', { id: 'tomato' })).data, null)
  assert.equal((await call('first', 'restoreDishes', { dishes: recipes })).created, 1)
  assert.equal([...db.dump().keys()].filter((id) => id.startsWith(COLLECTIONS.dishes + '/')).length, 2)
})

test('profile settings survive invitation renewal and binding without client-selected slots', async () => {
  const { call } = fixture()
  assert.equal((await call('first', 'profile', { displayName: '  布布  ', openId: 'second' })).account.displayName, '布布')
  assert.equal((await call('second', 'profile', { displayName: '一二' })).account.displayName, '一二')
  assert.equal((await call('first', 'profile', { displayName: '昵称\n换行' })).code, 'BAD_NAME')
  assert.equal((await call('first', 'profile', { displayName: '饭'.repeat(21) })).code, 'BAD_NAME')
  assert.equal((await call('first', 'invite')).account.displayName, '布布')
  const invite = await call('first', 'invite', { role: 'order' })
  const response = await call('second', 'join', { code: invite.code, role: 'cook', displayName: '冒名' })
  assert.equal(response.account.memberId, 'order')
  assert.equal(response.account.displayName, '一二')
  assert.equal(response.account.partnerDisplayName, '布布')
  const account = (await call('first', 'status')).account
  assert.equal(account.memberId, 'cook')
  assert.equal(account.partnerMemberId, 'order')
  assert.equal(account.partnerDisplayName, '一二')
  assert.equal((await call('first', 'profile', { displayName: '新称呼' })).account.pairId, account.pairId)
  assert.equal((await call('second', 'status')).account.partnerDisplayName, '新称呼')
})

test('both members can choose or change the cook for a specific day without changing slots', async () => {
  const { call, pair, pass } = fixture()
  await call('first', 'profile', { displayName: '一二' })
  await call('second', 'profile', { displayName: '布布' })
  await pair()
  await pair('third', 'fourth')
  assert.equal((await call('stranger', 'dailyCook', { date, op: 'get' })).code, 'NOT_PAIRED')
  assert.equal((await call('second', 'dailyCook', { date, op: 'get' })).assignment, null)
  assert.equal((await call('first', 'dailyCook', { date, op: 'set', memberId: 'outsider' })).code, 'BAD_INPUT')
  const a = await call('second', 'dailyCook', { date, op: 'set', memberId: 'cook', displayName: '冒名' })
  assert.deepEqual(a.assignment, { memberId: 'cook', displayName: '一二', updatedAt: '2026-12-03T01:00:00.000Z' })
  assert.equal((await call('first', 'dailyCook', { date, op: 'set', memberId: 'cook' })).changed, false)
  pass(1000)
  const b = await call('first', 'dailyCook', { date, op: 'set', memberId: 'order' })
  assert.deepEqual(b.assignment, { memberId: 'order', displayName: '布布', updatedAt: '2026-12-03T01:00:01.000Z' })
  assert.equal((await call('first', 'status')).account.memberId, 'cook')
  assert.deepEqual((await call('second', 'dailyCook', { date, op: 'get' })).assignment, b.assignment)
  assert.equal((await call('first', 'dailyCook', { date: '2026-12-04', op: 'get' })).assignment, null)
  assert.equal((await call('third', 'dailyCook', { date, op: 'get' })).assignment, null)
  await call('second', 'profile', { displayName: '新布布' })
  assert.equal((await call('first', 'dailyCook', { date, op: 'get' })).assignment.displayName, '新布布')
  const actions = (await call('second', 'activity')).items.filter((x) => x.entity === 'dailyCook')
  assert.deepEqual(actions.map((x) => [x.actorName, x.operation, x.summary]), [
    ['一二', 'change', date + ' · 布布'], ['布布', 'assign', date + ' · 一二']
  ])
  assert.equal(actions.some((x) => 'actorRole' in x), false)
  assert.equal((await call('third', 'activity')).items.some((x) => x.entity === 'dailyCook'), false)
})

test('either member can order regardless of the cook choice, and the partner uses the current name', async () => {
  const { call, data, pair } = fixture()
  await pair()
  await call('first', 'profile', { displayName: '一二' })
  await call('first', 'dailyCook', { date, op: 'set', memberId: 'cook' })
  await call('first', 'seedDishes', { dishes: recipes })
  const a = await call('first', 'appendOrderDish', { date, mealType, dishId: 'tomato' })
  const b = await call('second', 'appendOrderDish', { date, mealType, dishId: 'beef' })
  assert.equal(a.data.creatorName, '一二')
  assert.equal(b.data.creatorName, '成员二')
  assert.equal((await call('first', 'confirmOrder', { orderId: a.data._id })).ok, true)
  await call('first', 'profile', { displayName: '小一二' })
  assert.equal((await data('second', 'orders', 'get', { id: a.data._id })).data.creatorName, '小一二')
  assert.equal((await data('second', 'notifications', 'get')).data[0].creatorName, '小一二')
  const confirm = (await call('second', 'activity')).items.find((x) => x.operation === 'confirm')
  assert.equal(confirm.actorName, '一二')
})

test('existing couples that originally bound with opposite slots keep member and data keys', async () => {
  const { call, data, pair, db } = fixture()
  const pairId = await pair()
  const table = db.dump()
  const pairRow = table.get(COLLECTIONS.pairs + '/' + pairId)
  const originalCook = table.get(COLLECTIONS.accounts + '/' + pairRow.cook)
  const originalOrder = table.get(COLLECTIONS.accounts + '/' + pairRow.order)
  originalCook.role = 'order'
  originalOrder.role = 'cook'
  ;[pairRow.cook, pairRow.order] = [pairRow.order, pairRow.cook]
  // Simulate an existing 1.5.x pair and its un-named dashboard.
  assert.equal((await call('first', 'status')).account.memberId, 'order')
  assert.equal((await call('second', 'status')).account.memberId, 'cook')
  await call('first', 'seedDishes', { dishes: recipes })
  const original = await call('second', 'appendOrderDish', { date, mealType, dishId: 'beef' })
  await call('second', 'confirmOrder', { orderId: original.data._id })
  assert.equal((await call('first', 'profile', { displayName: '布布' })).account.memberId, 'order')
  assert.equal((await call('second', 'profile', { displayName: '一二' })).account.memberId, 'cook')
  const view = await data('first', 'orders', 'get', { id: original.data._id })
  assert.equal(view.data.creatorName, '一二')
  assert.equal(view.data.confirmed, true)
  const chosen = await call('second', 'dailyCook', { date, op: 'set', memberId: 'order' })
  assert.equal(chosen.assignment.displayName, '布布')
})
