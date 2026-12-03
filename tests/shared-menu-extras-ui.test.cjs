const test = require('node:test')
const assert = require('node:assert/strict')
const sharedMenu = require('../miniprogram/pages/assistant/shared-menu')

const date = '2026-12-03'
const tomato = { id: 'tomato', name: '番茄炒蛋' }
const beef = { id: 'beef', name: '小炒牛肉' }
const tofu = { id: 'tofu', name: '清蒸豆腐' }
const fish = { id: 'fish', name: '酸菜鱼' }
const corn = { id: 'corn', name: '玉米排骨汤' }
const first = { id: 'first', title: '优先推荐', reason: '按在售菜单搭配。', dishes: [tomato, beef], heartCount: 0, hearted: false, partnerHearted: false }
const second = { id: 'second', title: '换个搭配', reason: '按在售菜单搭配。', dishes: [fish, corn], heartCount: 0, hearted: false, partnerHearted: false }
const originalMenu = { date, mealType: 'dinner', options: [first, second] }
const saved = { id: 'saved-dinner', name: '忙碌日常', mealType: 'dinner', dishes: [tomato, beef] }
const event = (dataset) => ({ currentTarget: { dataset } })
const input = (value) => ({ detail: { value } })
const settle = () => new Promise((resolve) => setImmediate(resolve))

function setup(t, respond) {
  const account = { pairId: 'p1', memberId: 'cook', openId: 'one', paired: true }
  const previousApp = global.getApp
  const previousWx = global.wx
  const calls = []
  const cached = []
  const app = {
    getAccount: () => account,
    globalData: {},
    coupleAction(action, payload) {
      calls.push([action, payload])
      return respond(payload)
    },
    cacheOrderResult(value) { cached.push(value) }
  }
  global.getApp = () => app
  global.wx = { showToast() {} }
  t.after(() => {
    global.getApp = previousApp
    global.wx = previousWx
  })
  const page = {
    ...sharedMenu.methods,
    data: { ...sharedMenu.data, paired: true, toolsOpen: false },
    _scope: 'p1|cook|one',
    _visible: true,
    setData(patch) { Object.assign(this.data, patch) }
  }
  return { page, account, app, calls, cached }
}

test('the swap phrase targets one position of the explicitly selected recommendation', async (t) => {
  const reason = '选了清蒸豆腐，口味清淡。'
  const changed = { ...second, id: 'second-mild', reason, dishes: [fish, tofu] }
  const { page, calls } = setup(t, ({ op }) => op === 'get' ? originalMenu : {
    ...originalMenu, options: [first, changed], changedOptionId: changed.id,
    replacement: { ...tofu, reason }
  })

  await page.openSharedMenu()
  assert.equal(typeof page.openSharedMenuSwap, 'function')
  page.openSharedMenuSwap(event({ option: second.id, dish: fish.id }))
  assert.equal(page.swapSharedMenuByPhrase('第二道换个不辣的'), true)
  await settle()

  assert.deepEqual(calls[1], ['sharedMenu', { op: 'swap', optionId: 'second', dishId: 'corn', preference: 'mild' }])
  assert.deepEqual(page.data.sharedMenuOptions[0].dishes, [tomato, beef])
  assert.deepEqual(page.data.sharedMenuOptions[1].dishes, [fish, tofu])
  assert.equal(page.data.sharedMenuOptions[1].reason, reason)
  assert.equal(page.data.sharedMenuActiveOptionId, 'second-mild')
  assert.equal(page.data.sharedMenuSwapTarget, null)
})

test('the home ingredient phrase loads recommendations on demand and swaps the first position', async (t) => {
  const changed = { ...first, id: 'first-egg', reason: '用上家里的鸡蛋。', dishes: [{ id: 'egg', name: '蒸蛋羹' }, beef] }
  const { page, calls } = setup(t, ({ op }) => op === 'get' ? originalMenu : {
    ...originalMenu, options: [changed, second], changedOptionId: changed.id
  })

  assert.equal(typeof page.swapSharedMenuByPhrase, 'function')
  assert.equal(page.swapSharedMenuByPhrase('今晚谁做饭？'), false)
  assert.equal(page.swapSharedMenuByPhrase('家里有鸡蛋吗？'), false)
  assert.equal(page.swapSharedMenuByPhrase('家里有鸡蛋'), false)
  assert.equal(page.swapSharedMenuByPhrase('家里有鸡蛋，优先做鸡蛋'), true)
  await settle()

  assert.equal(page.data.toolsOpen, true)
  assert.equal(page.data.sharedMenuOpen, true)
  assert.deepEqual(calls, [
    ['sharedMenu', { op: 'get' }],
    ['sharedMenu', { op: 'swap', optionId: 'first', dishId: 'tomato', preference: 'ingredient', ingredient: '鸡蛋' }]
  ])
  assert.equal(page.data.sharedMenuOptions[0].dishes[0].name, '蒸蛋羹')
})

test('an unavailable position leaves the recommendation untouched', async (t) => {
  const { page, calls } = setup(t, () => originalMenu)
  await page.openSharedMenu()

  assert.equal(typeof page.swapSharedMenuByPhrase, 'function')
  assert.equal(page.swapSharedMenuByPhrase('第三道换个不辣的'), true)
  await settle()

  assert.deepEqual(calls.map(([, action]) => action.op), ['get'])
  assert.match(page.data.sharedMenuError, /第\s*3\s*道/)
  assert.deepEqual(page.data.sharedMenuOptions[0].dishes, [tomato, beef])
})

test('the ingredient picker keeps the current recommendation when no replacement fits', async (t) => {
  const { page, calls } = setup(t, ({ op }) => {
    if (op === 'get') return originalMenu
    throw new Error('没有用到香菇的可替换菜。')
  })
  await page.openSharedMenu()
  assert.equal(typeof page.openSharedMenuSwap, 'function')
  page.openSharedMenuSwap(event({ option: first.id, dish: beef.id }))
  page.pickSharedMenuSwap(event({ preference: 'ingredient' }))
  assert.equal(calls.length, 1)
  page.typeSharedMenuIngredient(input(' 香菇 '))
  await page.submitSharedMenuIngredient()

  assert.deepEqual(calls[1], ['sharedMenu', { op: 'swap', optionId: 'first', dishId: 'beef', preference: 'ingredient', ingredient: '香菇' }])
  assert.equal(page.data.sharedMenuError, '没有用到香菇的可替换菜。')
  assert.deepEqual(page.data.sharedMenuOptions[0].dishes, [tomato, beef])
  assert.equal(page.data.sharedMenuBusy, '')
})

test('a named recommendation is saved explicitly and reused only after a second explicit action', async (t) => {
  const order = { _id: 'my-order', mealType: 'dinner', confirmed: false }
  const { page, calls, app, cached } = setup(t, ({ op }) => {
    if (op === 'get') return originalMenu
    if (op === 'save') return { date, saved: [saved] }
    return { order, changed: true }
  })
  await page.openSharedMenu()
  assert.equal(typeof page.saveSharedMenuOption, 'function')
  page.saveSharedMenuOption(event({ id: first.id }))
  page.typeSharedMenuSaveName(input(' 忙碌日常 '))
  assert.deepEqual(calls.map(([, action]) => action.op), ['get'])

  await page.submitSharedMenuSave()
  assert.deepEqual(calls[1], ['sharedMenu', { op: 'save', optionId: 'first', name: '忙碌日常' }])
  assert.equal(page.data.savedMealsOpen, true)
  assert.equal(page.data.savedMeals[0].dishNames, '番茄炒蛋、小炒牛肉')
  assert.deepEqual(cached, [])

  await page.addSavedMealDraft(event({ id: saved.id }))
  const [action, payload] = calls[2]
  assert.equal(action, 'sharedMenu')
  assert.equal(payload.op, 'addSaved')
  assert.equal(payload.savedId, 'saved-dinner')
  assert.equal(payload.date, date)
  assert.match(payload.requestId, /^sm-[A-Za-z0-9-]+$/)
  assert.deepEqual(cached, [{ data: { ...order, creatorOpenId: 'one' } }])
  assert.equal(app.globalData.needRefreshOrders, true)
})

test('saving a confirmed lunch opens the saved panel independently and sends the selected meal only on submit', async (t) => {
  const { page, calls } = setup(t, ({ op }) => ({ date, saved: op === 'save' ? [{ ...saved, name: '工作日午餐', mealType: 'breakfast' }] : [] }))
  assert.equal(typeof page.saveTodayMeal, 'function')
  await page.saveTodayMeal(event({ meal: 'breakfast' }))
  assert.equal(page.data.savedMealsOpen, true)
  assert.equal(page.data.sharedMenuOpen, false)
  assert.deepEqual(calls, [['sharedMenu', { op: 'listSaved' }]])

  page.typeSharedMenuSaveName(input('工作日午餐'))
  await page.submitSharedMenuSave()
  assert.deepEqual(calls[1], ['sharedMenu', { op: 'save', mealType: 'breakfast', name: '工作日午餐' }])
  assert.equal(page.data.savedMeals[0].mealLabel, '午餐')
})

test('a saved meal can be opened without recommendations and an old-account draft response is ignored', async (t) => {
  let complete
  const { page, account, calls, cached } = setup(t, ({ op }) => op === 'listSaved' ? { date, saved: [saved] } :
    new Promise((resolve) => { complete = resolve }))
  assert.equal(typeof page.openSavedMeals, 'function')
  await page.openSavedMeals()
  assert.equal(page.data.sharedMenuOpen, false)
  assert.equal(page.data.savedMeals[0].name, '忙碌日常')
  const pending = page.addSavedMealDraft(event({ id: saved.id }))
  await page.addSavedMealDraft(event({ id: saved.id }))
  assert.equal(calls.length, 2)
  account.pairId = 'p2'
  complete({ order: { _id: 'old-order', confirmed: false }, changed: true })
  await pending
  assert.deepEqual(cached, [])
})

test('closing the panel during phrase loading cancels the follow-up swap', async (t) => {
  let complete
  const { page, calls } = setup(t, () => new Promise((resolve) => { complete = resolve }))
  assert.equal(typeof page.swapSharedMenuByPhrase, 'function')
  assert.equal(page.swapSharedMenuByPhrase('第二道换个不辣的'), true)
  page.closeSharedMenu()
  complete(originalMenu)
  await settle()

  assert.deepEqual(calls.map(([, action]) => action.op), ['get'])
  assert.equal(page.data.sharedMenuOpen, false)
  assert.deepEqual(page.data.sharedMenuOptions, [])
})
