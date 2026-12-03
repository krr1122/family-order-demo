const test = require('node:test')
const assert = require('node:assert/strict')
const { createService, COLLECTIONS } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')
const TODAY = '2026-12-03'
const YESTERDAY = '2026-12-02'
const RECIPES = [
  { _id: 'tomato', name: '番茄炒蛋', price: 4.5 },
  { _id: 'beef', name: '土豆牛肉', price: 9.0 },
  { _id: 'greens', name: '清炒小白菜', price: 3.0 }
]
function setup(options = {}) {
  let now = Date.parse(TODAY + 'T04:00:00Z')
  const db = simulatedDb()
  const env = { BUBU_ASSISTANT_HMAC_KEY: 'a1'.repeat(32) }
  const service = createService(db, { now: () => now, assistantEnv: env, log: { error() {} }, ...options })
  const call = (user, action, options) => service({ action, ...options }, user)
  const pair = async (a, b) => {
    const { code } = await call(a, 'invite')
    const response = await call(b, 'join', { code })
    assert.equal(response.ok, true)
    assert.equal((await call(a, 'seedDishes', { dishes: RECIPES })).ok, true)
    return response.account.pairId
  }
  const chat = (user, text) => call(user, 'assistant', { op: 'chat', text })
  const apply = (user, token) => call(user, 'assistant', { op: 'apply', token })
  const ownOrders = async (user) => (await call(user, 'data', {
    collection: 'orders', op: 'get', where: { creatorOpenId: user }
  })).data
  const append = (user, dishId, date = TODAY, mealType = 'breakfast') =>
    call(user, 'appendOrderDish', { date, mealType, dishId })
  return { db, call, pair, chat, apply, ownOrders, append, advance: (ms) => { now += ms } }
}

test('assistant chat does not mutate; caller-confirmed batch merges into one draft once', async () => {
  const f = setup()
  await f.pair('one', 'two')
  await f.pair('outside', 'other')
  const prior = await f.append('one', 'greens')
  const snapshot = structuredClone(f.db.dump())
  const suggestions = await f.chat('one', '午餐吃番茄炒蛋和土豆牛肉')
  assert.ok(suggestions.ok, JSON.stringify(suggestions))
  assert.equal(suggestions.proposal.kind, 'add')
  assert.deepEqual(suggestions.proposal.dishes.map((d) => d.id), ['tomato', 'beef'])
  assert.deepEqual(f.db.dump(), snapshot)
  const proposal = suggestions.proposal
  assert.equal((await f.apply('two', proposal.token)).ok, false)
  assert.equal((await f.apply('outside', proposal.token)).ok, false)
  assert.deepEqual(f.db.dump(), snapshot)
  const result = await f.apply('one', proposal.token)
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(result.order._id, prior.data._id)
  assert.equal(result.order.confirmed, false)
  assert.deepEqual(result.order.dishes.map((dish) => dish.dishId), ['greens', 'tomato', 'beef'])
  assert.equal(result.order.totalPrice, 16.5)
  assert.deepEqual(await f.ownOrders('two'), [])
  const removed = await f.call('one', 'removeOrderDishes', { orderId: result.order._id, dishIds: ['beef'] })
  assert.equal(removed.changed, true)
  assert.equal((await f.apply('one', proposal.token)).code, 'ASSISTANT_PLAN_USED')
  assert.deepEqual((await f.ownOrders('one'))[0].dishes.map((d) => d.dishId), ['greens', 'tomato'])
  assert.equal([...f.db.dump()].filter(([key]) => key.startsWith(COLLECTIONS.assistantActions + '/')).length, 1)
})

test('assistant append is atomic if menu has changed and never reopens confirmed orders', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const first = await f.chat('one', '午餐吃番茄炒蛋和土豆牛肉')
  assert.ok(first.proposal?.token, JSON.stringify(first))
  await f.call('two', 'data', { collection: 'dishes', op: 'update', id: 'beef', data: { isActive: false } })
  assert.equal((await f.apply('one', first.proposal.token)).code, 'NOT_FOUND')
  assert.deepEqual(await f.ownOrders('one'), [])
  const record = (await f.append('one', 'greens')).data
  await f.call('one', 'confirmOrder', { orderId: record._id })
  const second = await f.chat('one', '午餐吃番茄炒蛋')
  if (second.proposal) assert.equal((await f.apply('one', second.proposal.token)).code, 'ALREADY_CONFIRMED')
  assert.equal((await f.ownOrders('one'))[0].confirmed, true)
  assert.deepEqual((await f.ownOrders('one'))[0].dishes.map((d) => d.dishId), ['greens'])
})

test('assistant cancel token is versioned, owner-bound, removes tracked confirmation notification', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const order = (await f.append('one', 'tomato')).data
  const old = await f.chat('one', '取消今天午餐')
  assert.ok(old.proposal?.token, JSON.stringify(old))
  assert.equal(old.proposal.kind, 'cancel')
  assert.equal((await f.apply('two', old.proposal.token)).ok, false)
  await f.call('one', 'confirmOrder', { orderId: order._id })
  assert.equal((await f.apply('one', old.proposal.token)).code, 'ASSISTANT_ORDER_CHANGED')
  assert.equal((await f.ownOrders('one'))[0].confirmed, true)
  const fresh = await f.chat('one', '取消今天午餐')
  assert.ok(fresh.proposal?.token, JSON.stringify(fresh))
  const removed = await f.apply('one', fresh.proposal.token)
  assert.ok(removed.ok, JSON.stringify(removed))
  assert.equal(removed.removedOrderId, order._id)
  assert.deepEqual(await f.ownOrders('one'), [])
  assert.equal((await f.call('two', 'data', { collection: 'notifications', op: 'get' })).data.length, 0)
  assert.equal((await f.call('two', 'activity')).items.some((item) => item.operation === 'cancel' && item.summary.includes('已确认')), true)
  await f.append('one', 'tomato')
  assert.equal((await f.apply('one', fresh.proposal.token)).code, 'ASSISTANT_PLAN_USED')
  assert.equal((await f.ownOrders('one')).length, 1)
})

test('copying yesterday produces a new proposal without changing history or current orders', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const yesterday = (await f.append('two', 'tomato', YESTERDAY)).data
  await f.call('two', 'confirmOrder', { orderId: yesterday._id })
  const plan = await f.chat('one', '午餐和昨天一样')
  assert.ok(plan.proposal?.token, JSON.stringify(plan))
  assert.equal(plan.proposal.date, TODAY)
  assert.equal(plan.proposal.mealType, 'breakfast')
  assert.deepEqual(plan.proposal.dishes.map(({ id }) => id), ['tomato'])
  assert.deepEqual(await f.ownOrders('one'), [])
  f.advance(5 * 60 * 1000 + 1)
  const expired = await f.apply('one', plan.proposal.token)
  assert.equal(expired.ok, false)
  assert.deepEqual(await f.ownOrders('one'), [])
  assert.equal((await f.ownOrders('two'))[0]._id, yesterday._id)
})

test('generic cancellation enumerates only own pending and confirmed orders without writing', async () => {
  const f = setup()
  await f.pair('one', 'two')
  const draft = (await f.append('one', 'tomato')).data
  const confirmed = (await f.append('one', 'beef', TODAY, 'dinner')).data
  await f.call('one', 'confirmOrder', { orderId: confirmed._id })
  await f.append('two', 'greens')
  const snapshot = structuredClone(f.db.dump())
  const suggestion = await f.chat('one', '帮我取消订单')
  assert.ok(suggestion.ok, JSON.stringify(suggestion))
  assert.equal(suggestion.cancelChoices.length, 2)
  assert.deepEqual(suggestion.cancelChoices.map((row) => row.mealType), ['breakfast', 'dinner'])
  assert.deepEqual(f.db.dump(), snapshot)
  const selected = suggestion.cancelChoices.find((row) => row.mealType === 'breakfast')
  const twoResponses = await Promise.all([f.apply('one', selected.token), f.apply('one', selected.token)])
  assert.equal(twoResponses.filter((response) => response.ok).length, 1)
  assert.equal(twoResponses.find((response) => response.ok).removedOrderId, draft._id)
  assert.deepEqual((await f.ownOrders('one')).map((order) => order._id), [confirmed._id])
  assert.equal((await f.ownOrders('two')).length, 1)
})

test('optional model sends only current approved text and has no daily cap', async () => {
  const sent = []
  const f = setup({ assistantModel: async (...payload) => { sent.push(payload); return '这是一般的厨房建议。' } })
  await f.pair('one', 'two')
  const chat = (user, text, modelConsent) => f.call(user, 'assistant', { op: 'chat', text, modelConsent, modelProvider: 'deepseek-flash' })
  await chat('one', '简单说句你好', false)
  await chat('stranger', '简单说句你好', true)
  await chat('one', '我的手机号是13800138000', true)
  assert.equal(sent.length, 0)
  for (let i=0; i<60; i++) {
    const turn = await chat('one', '简单聊聊普通家常菜呀', true)
    assert.equal(turn.usedModel, true)
    f.advance(3500)
  }
  assert.equal(sent.length, 60)
  assert.deepEqual(sent[0], ['简单聊聊普通家常菜呀'])
  assert.doesNotMatch(JSON.stringify([...f.db.dump().values()]), /简单聊聊普通家常菜呀|13800138000/)
  await chat('two', '请说句厨房问候', true)
  assert.equal(sent.length, 61)
  const quick = await chat('two', '再给个厨房建议', true)
  assert.match(quick.reply, /稍等几秒/)
  assert.equal(sent.length, 61)
})


test('the butler answers real cook and dinner questions without paying the model or touching orders', async () => {
  const calls = []
  const f = setup({ assistantModel: async (text) => { calls.push(text); return 'not a real kitchen lookup' } })
  await f.pair('one', 'two')
  await f.call('two','profile',{displayName:'一二'})
  const info = (await f.call('two','status')).account
  const ask = (text) => f.call('one','assistant',{op:'chat',text,mealType:'dinner',modelConsent:true,modelProvider:'deepseek-flash'})
  assert.match((await ask('布布，今天谁做饭？')).reply,/还没选谁做饭/)
  await f.call('one','dailyCook',{op:'set',date:TODAY,memberId:info.memberId})
  assert.match((await ask('今天谁做饭？')).reply,/一二.*掌勺/)
  const order = (await f.append('one','tomato',TODAY,'dinner')).data
  assert.match((await ask('今晚点了什么？')).reply,/没有已确认/)
  await f.call('one','confirmOrder',{orderId:order._id})
  const snapshot = structuredClone(f.db.dump())
  assert.match((await ask('今晚点了啥？')).reply,/已确认：番茄炒蛋/)
  assert.match((await ask('吐槽一下今晚菜单')).reply,/番茄炒蛋.*独挑大梁/)
  assert.deepEqual(f.db.dump(),snapshot)
  assert.deepEqual(calls,[])
})

test('friendly order preview counts only this couple’s confirmed past meals once per slot and still waits for confirmation', async () => {
  const f = setup()
  f.advance(-3 * 86400000)
  await f.pair('one', 'two')
  await f.pair('outside', 'other')
  const save = async (user, date, dish = 'tomato') => {
    const prior = await f.append(user, dish, date)
    assert.equal(prior.ok,true)
    assert.equal((await f.call(user,'confirmOrder',{orderId:prior.data._id})).ok,true)
  }
  await save('one','2026-11-30')
  await save('two','2026-11-30')
  await save('two','2026-12-02')
  await save('outside','2026-12-01')
  await save('one','2026-12-04')
  await f.append('one','tomato','2026-12-01')
  f.advance(3 * 86400000)
  const snapshot = structuredClone(f.db.dump())
  const repeat = await f.chat('one','午餐和昨天一样')
  assert.match(repeat.reply,/今天午餐照着昨天来：番茄炒蛋/)
  assert.match(repeat.reply,/番茄炒蛋」近四周点过 2 回/)
  assert.doesNotMatch(repeat.reply,/好吃|最喜欢/)
  assert.equal(repeat.proposal.kind,'add')
  const fresh = await f.chat('one','午餐点清炒小白菜')
  assert.match(fresh.reply,/还想加点别的/)
  assert.doesNotMatch(fresh.reply,/近四周点过/)
  assert.deepEqual(f.db.dump(),snapshot)
})
