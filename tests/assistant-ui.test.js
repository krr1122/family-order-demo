'use strict'
const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const assistantDir = path.join(__dirname, '../miniprogram/pages/assistant')

const me = { paired: true, pairId: 'private-pair', memberId: 'cook' }
const preview = { kind: 'add', date: '2026-12-02', mealType: 'dinner', dishes: [{ id: 'd1', name: '番茄炒蛋' }], token: 'a-token' }
const cancels = [
  { kind: 'cancel', orderId: 'a', date: '2026-12-02', mealType: 'dinner', dishes: [{ id: 'd1', name: '番茄炒蛋' }], token: 'cancel-a' },
  { kind: 'cancel', orderId: 'b', date: '2026-12-03', mealType: 'breakfast', dishes: [{ id: 'd2', name: '饭团' }], token: 'cancel-b', confirmed: false }
]
const tap = (dataset) => ({ currentTarget: { dataset } })
const type = (value) => ({ detail: { value } })

function harness(handlers = {}, account = me, timers = { setTimeout, clearTimeout }, ui = {}) {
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
  const calls = [], cache = [], modals = [], navigation = [], scroll = [], clipboard = []
  let page
  const wx = { showModal: modal => modals.push(modal), navigateTo(options) { navigation.push(options.url); if (options.success) options.success() }, switchTab() {},
    pageScrollTo: options => scroll.push(options.selector), setClipboardData: ({ data }) => clipboard.push(data), ...ui }
  const file = path.join(assistantDir, 'assistant.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page: value => { page = value }, getApp: () => app,
    require: name => {
      const mixin = path.resolve(path.dirname(file), name + '.js')
      let result = { exports: {} }
      vm.runInNewContext(fs.readFileSync(mixin, 'utf8'), { module: result, getApp: () => app, require: require("node:module").createRequire(mixin), wx, ...timers }, { filename: mixin })
      return result.exports
    },
    wx
  }, { filename: file })
  page.setData = (data, done) => { Object.assign(page.data, data); if (done) done() }
  return { page, calls, modals, cache, app, navigation, scroll, clipboard }
}

test('助手使用独立的奶油色窗口和自定义标题，按微信胶囊位置留空', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(assistantDir, 'assistant.json'), 'utf8'))
  assert.equal(settings.navigationStyle, 'custom')
  assert.equal(settings.backgroundColor, '#fffaf3')
  assert.equal(settings.backgroundColorBottom, settings.backgroundColor)

  const { page } = harness({}, me, undefined, {
    getWindowInfo: () => ({ windowWidth: 375, statusBarHeight: 24 }),
    getMenuButtonBoundingClientRect: () => ({ top: 32, left: 280, height: 32 })
  })
  page.onLoad()
  assert.equal(page.data.navTop, 24)
  assert.equal(page.data.navHeight, 48)
  assert.ok(page.data.navSide >= 95)
})

test('助手返回上一页，直达页面时可以回厨房首页', () => {
  let back
  const { page } = harness({}, me, undefined, { navigateBack: options => { back = options } })
  page.backFromAssistant()
  assert.ok(back)
  let home
  const standalone = harness({}, me, undefined, {
    navigateBack: options => options.fail(),
    reLaunch: options => { home = options.url }
  })
  standalone.page.backFromAssistant()
  assert.equal(home, '/pages/home/home')
})

test('今日厨房首次加载，收起保留日期，再展开复用已读数据', async () => {
  const { page, calls } = harness({
    kitchenOverview: () => ({
      date: '2026-12-03', cookName: '布布',
      meals: [{ mealType: 'dinner', confirmedDishes: [{ id: 'one', name: '可乐鸡翅' }], draftOrders: [] }],
      missingIngredients: ['鸡翅中 10个', '可乐 1罐', '白萝卜 400克', '姜 3片'], unknownDishes: ['青椒肉丝']
    })
  })
  await page.onShow()
  await page.onReady()
  assert.equal(page.data.overviewMode, 'today')
  assert.equal(page.data.overviewToday.dateLabel, '12月3日 · 周四')
  assert.equal(page.data.overviewToday.meals[0].confirmedDishes[0].name, '可乐鸡翅')
  assert.equal(page.data.overviewToday.missingSummary, '鸡翅中 10个、可乐 1罐、白萝卜 400克等')
  assert.equal(page.data.overviewToday.unknownCount, 1)
  page.toggleKitchenOverview()
  assert.equal(page.data.overviewExpanded, false)
  assert.equal(page.data.overviewMode, 'today')
  await page.toggleKitchenOverview()
  assert.equal(page.data.overviewExpanded, true)
  assert.equal(calls.filter(call => call.action === 'kitchenOverview').length, 1)
})

test('代码回复区保留普通文字和原始缩进，三段示例可展开和逐段复制', async () => {
  const code = ['  console.log("Hello, World!");', '#include <stdio.h>\n\nint main(void) {\n    return 0;\n}', 'public class Hello {}']
  const fence = String.fromCharCode(96).repeat(3)
  const reply = '好呀，给你三个例子。\n\n' +
    [fence + 'javascript\n' + code[0] + '\n' + fence, '2. C\n' + code[1], '3. Java\n' + code[2]].join('\n\n')
  const { page, clipboard, scroll } = harness({ chat: () => ({ reply, usedModel: true }) })
  await page.onShow()
  page.typeDraft(type('给我三个代码例子'))
  await page.send()
  const message = page.data.messages.at(-1)
  assert.equal(message.parts[0].text, '好呀，给你三个例子。')
  assert.equal(message.parts.filter(part => part.kind === 'code').map(part => part.text).join('|'), code.join('|'))
  assert.equal(message.moreCodeCount, 2)
  assert.equal(message.codeExpanded, false)
  page.toggleReplyCode(tap({ id: message.id }))
  assert.equal(page.data.messages.at(-1).codeExpanded, true)
  page.copyReplyCode(tap({ id: message.id, part: 2 }))
  assert.deepEqual(clipboard, [code[1]])
  assert.equal(scroll.at(-1), '#' + message.id)
})

test('普通编号段落和未闭合的代码围栏仍完整显示文字', async () => {
  const reply = '1. Java\n先安装开发环境。\n\n' + String.fromCharCode(96).repeat(3) + 'js\nconsole.log(1)'
  const { page } = harness({ chat: () => ({ reply }) })
  await page.onShow()
  page.typeDraft(type('怎么开始'))
  await page.send()
  const message = page.data.messages.at(-1)
  assert.equal(message.parts.length, 1)
  assert.equal(message.parts[0].kind, 'text')
  assert.equal(message.parts[0].text, reply)
})

test('未绑定无法使用，没有模型配置时使用厨房规则', async () => {
  const a = harness({}, { paired: false })
  await a.page.onShow()
  a.page.typeDraft(type('午餐饭团'))
  await a.page.send()
  assert.equal(a.page.data.paired, false)
  assert.equal(a.calls.length, 0)
  const b = harness({ chat: async () => ({ reply: '厨房规则回答' }) })
  await b.page.onShow()
  b.page.typeDraft(type('午餐饭团'))
  await b.page.send()
  assert.deepEqual(b.calls[1], { op: 'chat', text: '午餐饭团', mealType: 'breakfast', modelConsent: false, modelProvider: 'deepseek-flash' })
})

test('默认开启聪明模式，追问只传本次模型对话，关闭后回到规则', async () => {
  const { page, calls } = harness({
    info: async () => ({ modelAvailable: true, kitchenAvailable: true, modelProvider: 'deepseek-flash' }),
    chat: async () => ({ reply: '布布回答', modelTurn: true, usedModel: true })
  })
  await page.onShow()
  assert.equal(page.data.modelConsent, true)
  page.typeDraft(type('第一条'))
  await page.send()
  page.typeDraft(type('下一条'))
  await page.send()
  assert.deepEqual(calls.at(-1), { op: 'chat', text: '下一条', mealType: 'breakfast', modelConsent: true,
    modelProvider: 'deepseek-flash', smartTools: true, kitchenConsent: true,
    turns: [{ question: '第一条', answer: '布布回答' }] })
  page.toggleTools()
  page.toggleModel()
  assert.equal(page.data.modelConsent, false)
  await page.onShow()
  assert.equal(page.data.modelConsent, false)
  page.typeDraft(type('普通模式问答'))
  await page.send()
  assert.equal(calls.at(-1).smartTools, undefined)
  assert.equal(calls.at(-1).turns, undefined)
})

test('聪明模式下由模型选择排行工具，关闭后由规则打开排行', async () => {
  const { page, calls } = harness({
    info: () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }),
    chat: () => ({ reply: '给你打开排行。', usedModel: true, panel: { name: 'ranking' } }),
    kitchenOverview: () => ({ startDate: '2026-11-06', endDate: '2026-12-03', mostOrdered: [], mostLiked: [] })
  })
  await page.onShow()
  page.typeDraft(type('看看菜品排行'))
  await page.send()
  assert.equal(calls[1].op, 'chat')
  assert.equal(calls[1].smartTools, true)
  assert.deepEqual(calls[2], { action: 'kitchenOverview', op: 'ranking' })
  page.toggleTools()
  page.toggleModel()
  page.typeDraft(type('看看菜品排行'))
  await page.send()
  assert.deepEqual(calls.at(-1), { action: 'kitchenOverview', op: 'ranking' })
})

test('模型选中查新菜后调用联网工具，卡片只给确认入口', async () => {
  const { page, calls } = harness({
    info: () => ({ modelAvailable: true, kitchenAvailable: true, modelProvider: 'deepseek-flash' }),
    chat: () => ({ lookup: { task: 'dish', name: '可乐鸡翅' } }),
    smartLookup: () => ({ reply: '已填参考材料', dishDraft: { name: '可乐鸡翅', ingredients: ['鸡翅'] } })
  })
  await page.onShow()
  page.typeDraft(type('菜单里新增可乐鸡翅'))
  await page.send()
  assert.equal(calls.at(-1).op, 'smartLookup')
  assert.equal(page.data.assistantDishDraft.name, '可乐鸡翅')
  assert.equal(calls.some(call => call.op === 'apply'), false)
})

test('聪明模式保留推荐与实际保存的菜品，确认卡可见且没有自动写入', async () => {
  const context = { kind: 'recommendations', dishIds: ['egg', 'wing', 'dumpling'], mealType: 'dinner' }
  const { page, calls, app, navigation, scroll } = harness({
    info: () => ({ modelAvailable: true, kitchenAvailable: true, modelProvider: 'deepseek-flash' }),
    chat: ({ text }) => {
      if (text.includes('推荐')) return { lookup: { task: 'recommend' } }
      if (text.includes('菜单')) return { lookup: { task: 'dish', name: '奶茶' } }
      return { reply: '好呀，布布先给你准备待确认单。', usedModel: true, proposal: preview }
    },
    smartLookup: ({ lookup }) => lookup.task === 'recommend'
      ? { reply: '试试这几道', menuRecommendations: [{ id: 'dumpling', name: '饺子' }], kitchenContext: context }
      : { reply: '草稿准备好啦', dishDraft: { name: '奶茶', ingredients: ['牛奶'] } }
  })
  async function send(text) {
    page.typeDraft(type(text))
    await page.send()
  }
  await page.onShow()
  await send('推荐晚饭')
  await send('除了饺子我都要')
  assert.deepEqual(calls.at(-1).kitchenContext, context)
  assert.equal(scroll.at(-1), '#assistant-order-preview')

  await send('往菜单里加奶茶')
  page.openDishDraft()
  assert.match(navigation.at(-1), /dish-edit/)
  const handedOff = app.globalData.assistantDishDraft
  assert.equal(page.currentKitchenContext(), null)
  handedOff.onSaved('actual-tea-id')
  await send('加好了，现在你可以帮我下单吗')
  assert.deepEqual(calls.at(-1).kitchenContext, { kind: 'addedDish', dishIds: ['actual-tea-id'] })
  const recent = { kind: 'addedDish', dishIds: ['saved-in-management'] }
  app.recentSavedKitchenDish = () => ({ value: recent, at: Date.now(), version: undefined })
  page.onUnload()
  await page.onShow()
  await send('马上点它')
  assert.deepEqual(calls.at(-1).kitchenContext, recent)
  app._sessionVersion = 2
  handedOff.onSaved('old-id')
  assert.equal(page.currentKitchenContext(), null)
  assert.equal(calls.some(call => call.op === 'apply'), false)
})

test('搜菜结果用真实菜名显示，选择一项只准备这一道的确认单', async () => {
  const match = [{ id:'classic',name:'红烧肉' },{ id:'quail',name:'鹌鹑蛋红烧肉' }]
  const selected = { ...preview, dishes:[match[1]] }
  const { page, calls, scroll } = harness({
    chat: () => ({ reply:'布布找到了这些菜。',menuSearch:match }),
    prepareMenuPick: () => ({ reply:'好呀，先给你准备这道菜。',proposal:selected })
  })
  await page.onShow()
  page.pickMeal(tap({ meal:'dinner' }))
  page.typeDraft(type('搜红烧肉'))
  await page.send()
  assert.deepEqual(page.data.menuSearch,match)
  assert.equal(scroll.at(-1),'#assistant-web-result')
  await page.pickMenuSearchDish(tap({id:'quail'}))
  assert.deepEqual(calls.at(-1),{op:'prepareMenuPick',dishId:'quail',mealType:'dinner'})
  assert.equal(page.data.proposal.dishSummary,'鹌鹑蛋红烧肉')
  assert.equal(scroll.at(-1),'#assistant-order-preview')
  assert.equal(calls.some(call=>call.op==='apply'),false)
})

test('聊天里的厨房工具能定位可见面板，重开换菜结果不会重复执行换菜', async () => {
  const option = { id: 'first', dishes: [{ id: 'd1', name: '番茄炒蛋' }] }
  const { page, calls, app, scroll, navigation } = harness({
    info: () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }),
    chat: ({ text }) => ({ reply: '入口就在这儿～', usedModel: true, panel: text === '换一道'
      ? { name: 'swap', request: text } : { name: text === '没有打开呀？' ? 'ranking' : text } }),
    kitchenOverview: ({ op }) => op === 'today' ? { date: '2026-12-03', meals: [] } : { mostOrdered: [], mostLiked: [] },
    sharedMenu: ({ op }) => op === 'listSaved' ? { saved: [] } : { options: [option] }
  })
  app.globalData.db = {}
  app.fetchAllCloudDishes = async () => [{ _id: 'd1', name: '番茄炒蛋' }]
  await page.onShow()
  for (const [tool, target, field] of [
    ['today', '#assistant-overview', 'overviewMode'], ['ranking', '#assistant-overview', 'overviewMode'],
    ['shared_menu', '#assistant-shared-menu', 'sharedMenuOpen'], ['saved_meals', '#assistant-saved-meals', 'savedMealsOpen'],
    ['cook_notes', '#assistant-cook-notes', 'cookNotesOpen'], ['ingredients', null, 'ingredientsOpen']
  ]) {
    page.typeDraft(type(tool))
    await page.send()
    assert.ok(page.data[field], tool)
    assert.ok(page.data.smartPanelLabel, tool)
    if (target) assert.equal(scroll.at(-1), target, tool)
    if (tool === 'ingredients') page.closeIngredients()
  }
  page.typeDraft(type('换一道'))
  await page.send()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.filter(call => call.op === 'swap').length, 1)
  assert.equal(scroll.at(-1), '#assistant-shared-menu')
  page.typeDraft(type('没有打开呀？'))
  await page.send()
  assert.match(page.data.messages.at(-1).text, /双人菜单/)
  await page.retrySmartPanel()
  assert.equal(calls.filter(call => call.op === 'swap').length, 1)
  page.typeDraft(type('shopping'))
  await page.send()
  assert.match(navigation.at(-1), /cooking\?section=shopping/)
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
  assert.deepEqual(cache, [[{ data: order }, null, true]])
  assert.equal(app.globalData.needRefreshOrders, true)
  assert.equal(page.data.proposal, null)
  assert.equal(page.data.messages.at(-1).text, '已加入')
})

test('取消当前未保存的卡只收起预览，取消刚保存的订单走单项确认', async () => {
  const recent = { id: 'order1', date: preview.date, mealType: 'dinner', createTime: '2026-12-02T10:00:00.000Z' }
  const cancellation = { ...preview, kind: 'cancel', orderId: recent.id, token: 'qa-exact-token', confirmed: true }
  const { page, calls, app } = harness({
    chat: ({ text, pendingOrderPreview }) => text !== '取消' ? { reply: '准备好啦', proposal: preview }
      : pendingOrderPreview ? { reply: '布布把预览收起来啦。' } : { reply: '看看是不是刚才那单。', proposal: cancellation },
    apply: () => ({ reply: '已取消', removedOrderId: recent.id })
  })
  app.recentKitchenOrder = () => recent
  await page.onShow()
  page.typeDraft(type('今晚吃番茄炒蛋'))
  await page.send()
  page.typeDraft(type('取消'))
  await page.send()
  assert.equal(calls.at(-1).pendingOrderPreview, true)
  assert.equal(page.data.showCancelPicker, false)

  page.typeDraft(type('取消'))
  await page.send()
  assert.deepEqual(calls.at(-1).recentOrder, recent)
  assert.equal(calls.at(-1).pendingOrderPreview, undefined)
  assert.equal(page.data.selectedCancelId, recent.id)
  assert.equal(page.data.cancelChoices[0].statusLabel, '已确认')
  assert.equal(calls.some(call => call.op === 'apply'), false)
  await page.confirmCancelSelection()
  assert.deepEqual(calls.at(-1), { op: 'apply', token: 'qa-exact-token' })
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
  assert.equal(page.data.modelConsent, true)
  assert.equal(modals.length, 0)
  page.toggleTools()
  assert.equal(page.data.toolsOpen, true)
  assert.equal(calls.length, 1)
  assert.equal(page.data.modelConsent, true)
  page.toggleModel()
  assert.equal(page.data.modelConsent, false)
  page.toggleTools()
  assert.equal(page.data.toolsOpen, false)
  assert.equal(page.data.modelConsent, false)
  page.toggleTools()
  page.toggleModel()
  assert.equal(page.data.modelConsent, true)
  assert.equal(modals.length, 0)
})


test('smart mode opens from the settings panel, and loading/offline states never enable it', async () => {
  const a = harness({ info: async () => ({ modelAvailable: true, modelProvider: 'deepseek-flash' }) })
  await a.page.onShow()
  assert.equal(a.page.data.toolsOpen,false)
  assert.equal(a.page.data.modelInfo,'ready')
  a.page.toggleModel()
  assert.equal(a.page.data.modelConsent,true)
  a.page.toggleTools()
  a.page.toggleModel()
  assert.equal(a.page.data.modelConsent,false)
  a.page.toggleModel()
  assert.equal(a.page.data.modelConsent,true)
  assert.equal(a.modals.length,0)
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

test('厨房安排和排行问法打开本地数据卡片', async () => {
  const { page, calls } = harness({
    kitchenOverview: ({ op }) => op === 'today'
      ? { date: '2026-12-03', cookName: '布布', meals: [{ mealType: 'dinner', confirmedDishes: [{ id: 'd1', name: '番茄炒蛋' }], draftOrders: [] }], missingIngredients: ['鸡蛋'], unknownDishes: [] }
      : { startDate: '2026-11-06', endDate: '2026-12-03', mostOrdered: [{ id: 'd1', name: '番茄炒蛋', count: 3 }], mostLiked: [] }
  })
  await page.onShow()
  page.typeDraft(type('今晚怎么安排？'))
  await page.send()
  assert.deepEqual(calls.at(-1), { action: 'kitchenOverview', op: 'today' })
  assert.equal(page.data.overviewToday.cookName, '布布')
  assert.equal(page.data.overviewToday.meals[0].confirmedDishes[0].name, '番茄炒蛋')
  page.typeDraft(type('最近点得最多的是哪道菜？'))
  await page.send()
  assert.deepEqual(calls.at(-1), { action: 'kitchenOverview', op: 'ranking' })
  assert.equal(page.data.overviewRanking.mostOrdered[0].count, 3)
  assert.equal(page.data.draft, '')
  assert.ok(!calls.some(call => call.op === 'chat'))
})

test('情侣身份变化时丢弃旧厨房卡片返回', async () => {
  const account = { ...me }
  let release
  const { page } = harness({ kitchenOverview: () => new Promise(resolve => { release = resolve }) }, account)
  await page.onShow()
  const pending = page.openKitchenToday()
  account.pairId = 'other-pair'
  await page.onShow()
  release({ date: '2026-12-03', cookName: '旧昵称' })
  await pending
  assert.equal(page.data.overviewMode, '')
  assert.equal(page.data.overviewToday, null)
  assert.equal(page.data.busy, '')
})

test('采购选择器读取未完成时可以返回，旧响应不重新打开弹窗', async () => {
  let release
  const { page } = harness({ data: () => new Promise(resolve => { release = resolve }) })
  await page.onShow()
  const pending = page.openIngredients()
  assert.equal(page.data.ingredientsBusy, 'dishes')
  page.closeIngredients()
  assert.equal(page.data.ingredientsOpen, false)
  assert.equal(page.data.busy, '')
  release({ data: [{ _id: 'egg', name: '番茄炒蛋' }] })
  await pending
  assert.equal(page.data.ingredientsChoices.length, 0)
})

test('页面显示旧绑定时，采购选择器先刷新身份且不发起数据请求', async () => {
  const account = { ...me }
  const { page, calls } = harness({}, account)
  await page.onShow()
  account.paired = false
  await page.openIngredients()
  assert.equal(page.data.paired, false)
  assert.equal(page.data.ingredientsOpen, false)
  assert.equal(page.data.ingredientsBusy, '')
  assert.equal(page.data.busy, '')
  assert.equal(calls.some(call => call.action === 'data'), false)
})

test('采购加载超时恢复返回和重试，晚到的响应不覆盖错误', async () => {
  let release
  let expire
  const { page } = harness({ data: () => new Promise(resolve => { release = resolve }) }, me, {
    setTimeout: callback => { expire = callback }, clearTimeout() {}
  })
  await page.onShow()
  const pending = page.openIngredients()
  expire()
  await pending
  assert.equal(page.data.ingredientsBusy, '')
  assert.match(page.data.ingredientsError, /超时/)
  release({ data: [{ _id: 'egg', name: '番茄炒蛋' }] })
  assert.equal(page.data.ingredientsChoices.length, 0)
})

test('聊天渲染菜品草稿，主动打开表单才给它传递草稿', async () => {
  const account = { ...me, openId: 'real-openid' }
  const dishDraft = { name: '可乐鸡翅', ingredients: ['鸡翅', '可乐'], description: '家常口味', cuisine: 'home' }
  const { page, app, navigation, calls } = harness({
    chat: () => ({ reply: '食材已备好', dishDraft, kitchenSources: [{ title: '食谱', url: 'https://example.com/recipe' }] })
  }, account)
  await page.onShow()
  page.typeDraft(type('菜单里加一道可乐鸡翅'))
  await page.send()
  assert.equal(page.data.assistantDishDraft.name, '可乐鸡翅')
  assert.equal(page.data.kitchenSources.length, 1)
  assert.equal(navigation.length, 0)
  assert.equal(app.globalData.assistantDishDraft, undefined)
  page.openDishDraft()
  assert.equal(navigation[0], '/pages/dish-edit/dish-edit?source=assistant')
  assert.equal(app.globalData.assistantDishDraft.dish.name, '可乐鸡翅')
  assert.equal(page.data.assistantDishDraft, null)
  assert.equal(calls.some(call => call.action === 'data' || call.op === 'apply'), false)
})
