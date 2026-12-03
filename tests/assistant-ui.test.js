'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const me = { paired: true, pairId: 'private-pair', memberId: 'cook' }
const preview = { kind: 'add', date: '2026-12-02', mealType: 'dinner', dishes: [{ id: 'd1', name: '番茄炒蛋' }], token: 'a-token' }
const cancels = [
  { kind: 'cancel', orderId: 'a', date: '2026-12-02', mealType: 'dinner', dishes: [{ id: 'd1', name: '番茄炒蛋' }], token: 'cancel-a' },
  { kind: 'cancel', orderId: 'b', date: '2026-12-03', mealType: 'breakfast', dishes: [{ id: 'd2', name: '饭团' }], token: 'cancel-b', confirmed: false }
]
const tap = (dataset) => ({ currentTarget: { dataset } })
const type = (value) => ({ detail: { value } })

function harness(handlers = {}, account = me) {
  const app = {
    globalData: {},
    getAccount: () => account,
    cacheOrderResult: (...args) => cache.push(JSON.parse(JSON.stringify(args))),
    async coupleAction(action, payload) {
      if (action !== 'assistant') {
        calls.push({ action, ...JSON.parse(JSON.stringify(payload)) })
        if (handlers[action]) return handlers[action](payload)
        throw Error('unexpected action ' + action)
      }
      calls.push(JSON.parse(JSON.stringify(payload)))
      return handlers[payload.op] ? handlers[payload.op](payload) : { modelAvailable: false }
    }
  }
  const calls = [], cache = [], modals = []
  let page
  const file = path.join(__dirname, '../miniprogram/pages/assistant/assistant.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page: value => { page = value }, getApp: () => app,
    require: name => {
      const mixin = path.resolve(path.dirname(file), name + '.js')
      let result = { exports: {} }
      vm.runInNewContext(fs.readFileSync(mixin, 'utf8'), { module: result, getApp: () => app, require }, { filename: mixin })
      return result.exports
    },
    wx: { showModal: modal => modals.push(modal), navigateTo() {}, switchTab() {} }
  }, { filename: file })
  page.setData = data => Object.assign(page.data, data)
  return { page, calls, modals, cache, app }
}

test('unpaired account is gated and rule mode is default', async () => {
  const a = harness({}, { paired: false })
  await a.page.onShow()
  a.page.typeDraft(type('午餐饭团'))
  await a.page.send()
  assert.equal(a.page.data.paired, false)
  assert.equal(a.calls.length, 0)
  const b = harness({ info: async () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }), chat: async () => ({ reply: '厨房规则回答' }) })
  await b.page.onShow()
  b.page.typeDraft(type('午餐饭团'))
  await b.page.send()
  assert.deepEqual(b.calls[1], { op: 'chat', text: '午餐饭团', mealType: 'breakfast', modelConsent: false, modelProvider: 'deepseek-flash' })
})

test('DeepSeek only accepts explicit session consent; never sends history with later messages', async () => {
  const { page, calls, modals } = harness({ info: async () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }), chat: async () => ({ reply: '布布' }) })
  await page.onShow()
  page.toggleTools()
  page.toggleModel()
  assert.match(modals[0].content, /DeepSeek Flash.*计费/)
  assert.equal(page.data.modelConsent, false)
  modals[0].success({ confirm: true })
  page.typeDraft(type('第一条'))
  await page.send()
  page.typeDraft(type('下一条'))
  await page.send()
  assert.deepEqual(calls.at(-1), { op: 'chat', text: '下一条', mealType: 'breakfast', modelConsent: true, modelProvider: 'deepseek-flash' })
  page.toggleModel()
  assert.equal(page.data.modelConsent, false)
})

test('yesterday proposal stays a draft until explicit confirmation then updates cache', async () => {
  const order = { _id: 'order1', date: preview.date, mealType: preview.mealType, dishes: preview.dishes }
  const { page, calls, cache, app } = harness({
    chat: async () => ({ reply: '请确认', proposal: preview }), apply: async () => ({ reply: '已加入', order })
  })
  await page.onShow()
  page.pickExample(tap({ text: '昨天晚餐点番茄炒蛋' }))
  await page.send()
  assert.equal(calls.length, 2)
  assert.equal(page.data.proposal.date, '2026-12-02')
  assert.equal(page.data.proposal.mealLabel, '晚餐')
  await page.confirmProposal()
  assert.deepEqual(calls[2], { op: 'apply', token: 'a-token' })
  assert.deepEqual(cache, [[{ data: order }]])
  assert.equal(app.globalData.needRefreshOrders, true)
  assert.equal(page.data.proposal, null)
  assert.equal(page.data.messages.at(-1).text, '已加入')
})

test('in-chat cancellation picker requires a selection and uses only its signed token', async () => {
  const { page, calls, cache } = harness({
    chat: async () => ({ reply: '请选择', cancelChoices: cancels }),
    apply: async () => ({ reply: '已取消', removedOrderId: 'b' })
  })
  await page.onShow()
  page.typeDraft(type('取消我点的单'))
  await page.send()
  assert.equal(page.data.showCancelPicker, true)
  assert.equal(page.data.cancelChoices.length, 2)
  assert.equal(page.data.selectedCancelId, '')
  await page.confirmCancelSelection()
  assert.equal(calls.length, 2)
  page.selectCancel(tap({ id: 'unknown' }))
  assert.equal(page.data.selectedCancelId, '')
  page.selectCancel(tap({ id: 'b' }))
  await page.confirmCancelSelection()
  assert.deepEqual(calls[2], { op: 'apply', token: 'cancel-b' })
  assert.deepEqual(cache, [[{ data: null }, 'b']])
  assert.equal(page.data.showCancelPicker, false)
})

test('exact cancellation also opens picker; new typed text discards prior tokens', async () => {
  const { page, calls } = harness({ chat: async () => ({ reply: '请选择', proposal: cancels[0] }) })
  await page.onShow()
  page.typeDraft(type('取消昨天晚餐'))
  await page.send()
  assert.equal(page.data.showCancelPicker, true)
  assert.equal(page.data.selectedCancelId, 'a')
  page.hideCancelSelection()
  assert.equal(page.data.showCancelPicker, false)
  page.openCancelSelection()
  assert.equal(page.data.showCancelPicker, true)
  page.typeDraft(type('后天吃什么？'))
  assert.equal(page.data.cancelChoices.length, 0)
  await page.confirmCancelSelection()
  assert.equal(calls.length, 2)
})

test('failed chat keeps draft and failed confirm does not update cache', async () => {
  let fail = true
  const { page, cache } = harness({
    chat: async () => {
      if (fail) throw Error('网络暂时不可用')
      return { reply: '请确认', proposal: preview }
    },
    apply: async () => { throw Error('菜单已发生变化') }
  })
  await page.onShow()
  page.typeDraft(type('昨天点一份番茄炒蛋'))
  await page.send()
  assert.equal(page.data.draft, '昨天点一份番茄炒蛋')
  assert.equal(page.data.error, '网络暂时不可用')
  assert.equal(page.data.messages.length, 0)
  fail = false
  await page.send()
  await page.confirmProposal()
  assert.equal(page.data.error, '菜单已发生变化')
  assert.equal(cache.length, 0)
})

test('typed dinner question opens the shared menu without contacting the text model', async () => {
  const { page, calls } = harness({ sharedMenu: async () => ({ date: '2026-12-03', options: [] }) })
  await page.onShow()
  page.typeDraft(type('布布，今晚吃什么？'))
  await page.send()
  assert.equal(page.data.toolsOpen, true)
  assert.equal(page.data.sharedMenuOpen, true)
  assert.equal(page.data.sharedMenuDate, '2026-12-03')
  assert.deepEqual(calls.at(-1), { action: 'sharedMenu', op: 'get' })
  assert.equal(page.data.draft, '')
})

test('shared menu ingredient chooser marks at-home items and writes only explicit missing rows', async () => {
  const { page, calls } = harness({
    menuShopping: async ({ op }) => op === 'preview'
      ? { date: '2026-12-03', ingredients: [{ name: '鸡蛋', detail: '2 个' }, { name: '番茄' }], unknownDishes: ['自制小菜'] }
      : { added: ['番茄'], changed: true }
  })
  await page.onShow()
  await page.openIngredientsForDishes(['tomato', 'custom', 'tomato'])
  assert.equal(page.data.ingredientsPreviewed, true)
  assert.equal(page.data.ingredientsUnknown[0], '自制小菜')
  assert.equal(page.data.ingredientWanted, 2)
  page.toggleIngredientHave(tap({ index: 0 }))
  assert.equal(page.data.ingredientWanted, 1)
  assert.equal(calls.some(call => call.action === 'menuShopping' && call.op === 'add'), false)
  await page.addMissingIngredients()
  assert.deepEqual(calls.at(-1), { action: 'menuShopping', op: 'add', date: '2026-12-03', dishIds: ['tomato', 'custom'], names: ['番茄'], haveNames: ['鸡蛋'] })
  assert.match(page.data.ingredientsNotice, /已同步/)
  await page.addMissingIngredients()
  assert.equal(calls.filter(call => call.action === 'menuShopping' && call.op === 'add').length, 1)
})

test('ingredient panel does not claim success when the service rejects stale ingredients', async () => {
  const { page } = harness({
    menuShopping: async ({ op }) => {
      if (op === 'preview') return { date: '2026-12-03', ingredients: [{ name: '鸡蛋' }], unknownDishes: [] }
      throw Error('菜品食材已变更，请重新整理')
    }
  })
  await page.onShow()
  await page.openIngredientsForDishes(['tomato'])
  await page.addMissingIngredients()
  assert.equal(page.data.ingredientsNotice, '')
  assert.match(page.data.ingredientsError, /已变更/)
  page.closeIngredients()
  assert.equal(page.data.ingredientsOpen, false)
})


test('new UI does not grant paid model access against an older or mismatching backend', async () => {
  const { page, modals } = harness({ info: async () => ({ modelAvailable: true }) })
  await page.onShow()
  page.toggleTools()
  page.toggleModel()
  assert.equal(page.data.modelAvailable, false)
  assert.equal(page.data.modelConsent, false)
  assert.equal(modals.length, 0)
})


test('tools default to a single collapsed entry; opening or closing never toggles model consent', async () => {
  const { page, calls, modals } = harness({ info: async () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }) })
  await page.onShow()
  assert.equal(page.data.toolsOpen, false)
  assert.equal(page.data.modelConsent, false)
  assert.equal(modals.length, 0)
  page.toggleTools()
  assert.equal(page.data.toolsOpen, true)
  assert.equal(calls.length, 1)
  assert.equal(modals.length, 0)
  page.toggleModel()
  assert.equal(page.data.modelConsent, false)
  modals[0].success({ confirm: true })
  page.toggleTools()
  assert.equal(page.data.toolsOpen, false)
  assert.equal(page.data.modelConsent, true)
  page.toggleTools()
  page.toggleModel()
  assert.equal(page.data.modelConsent, false)
})


test('smart mode opens from the settings panel, and loading/offline states never enable it', async () => {
  const a = harness({ info: async () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }) })
  await a.page.onShow()
  assert.equal(a.page.data.toolsOpen,false)
  assert.equal(a.page.data.modelInfo,'ready')
  a.page.toggleModel()
  assert.equal(a.modals.length,0)
  a.page.toggleTools()
  a.page.toggleModel()
  assert.equal(a.modals.length,1)
  assert.equal(a.page.data.modelConsent,false)
  a.modals[0].success({ confirm:true })
  assert.equal(a.page.data.modelConsent,true)
  a.page.toggleModel()
  assert.equal(a.page.data.modelConsent,false)
  const b=harness()
  await b.page.onShow()
  assert.equal(b.page.data.modelInfo,'unconfigured')
  b.page.toggleTools()
  b.page.toggleModel()
  assert.equal(b.modals.length,0)
  const c=harness({info: async()=>{throw Error('offline')}})
  await c.page.onShow()
  assert.equal(c.page.data.modelInfo,'error')
  c.page.toggleTools()
  c.page.toggleModel()
  assert.equal(c.modals.length,0)
})
