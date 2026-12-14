'use strict'

const mealLabels = { breakfast: '午餐', dinner: '晚餐' }
const textLimit = 20
const swapEditor = { sharedMenuSwapTarget: null, sharedMenuIngredientOpen: false, sharedMenuIngredient: '' }
const saveEditor = { sharedMenuSaveSource: null, sharedMenuSaveName: '' }
const menuPanel = {
  sharedMenuOpen: false, sharedMenuError: '', sharedMenuDate: '', sharedMenuOptions: [],
  sharedMenuActiveOptionId: '', ...swapEditor
}
const savedPanel = { savedMealsOpen: false, savedMealsDate: '', savedMealsError: '', savedMeals: [] }
const data = { ...menuPanel, ...savedPanel, ...saveEditor, sharedMenuBusy: '' }

const readDataset = (event) => event && event.currentTarget && event.currentTarget.dataset || {}
const readText = (event) => String(event && event.detail && event.detail.value || '').slice(0, textLimit)
const viewOptions = (items) => (Array.isArray(items) ? items : []).filter((item) =>
  item && typeof item.id === 'string' && Array.isArray(item.dishes)).map((item) => ({
  ...item, dishIds: item.dishes.map((dish) => dish.id),
  dishNames: item.dishes.map((dish) => dish.name).join('、')
}))
const currentScope = () => {
  const app = getApp()
  const account = typeof app.getAccount === 'function' ? app.getAccount() : null
  return account && account.paired ? [account.pairId, account.memberId, account.openId].join('|') : ''
}
const requestId = () => ('sm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2))
const isOpen = (page, panel) => panel === 'saved' ? page.data.savedMealsOpen : page.data.sharedMenuOpen
const errorKey = (panel) => panel === 'saved' ? 'savedMealsError' : 'sharedMenuError'

function canUse(page) {
  return page._visible !== false && page.data.paired && page._scope && page._scope === currentScope()
}

function parseSwap(text) {
  if (typeof text !== 'string') return null
  const phrase = text.trim().replace(/^布布(?:管家)?[，,：:\s]*/, '').replace(/[。！？?!\s]+$/, '')
  const prioritize = phrase.match(/^(?:家里(?:还)?有[^，,。！？?!；;]+[，,]\s*)?(?:请)?优先(?:用|做)\s*([^，,。！？?!；;\s]{1,20})$/)
  if (prioritize) return { position: 1, preference: 'ingredient', ingredient: prioritize[1] }

  const directive = phrase.replace(/^把/, '')
  const ordinal = directive.match(/^第\s*([一二两三四五六七八九十]|\d+)\s*道(?:菜)?\s*/)
  const change = (ordinal ? directive.slice(ordinal[0].length) : directive).match(/^换(?:成|一道|一个|个|道|一下|掉)?\s*(.*)$/)
  if (!change) return null
  const digits = '一二三四五六七八九十'
  const spokenNumber = ordinal && (ordinal[1] === '两' ? 2 : digits.indexOf(ordinal[1]) + 1)
  const position = ordinal ? spokenNumber || Number(ordinal[1]) : 1
  if (/^(?:不辣|清淡)(?:的|一点|点|菜)?$/.test(change[1])) return { position, preference: 'mild' }
  const ingredient = change[1].match(/^(?:用|有|含)\s*([^，,。！？?!；;\s]{1,20}?)(?:的|的菜)?$/)
  if (ingredient) return { position, preference: 'ingredient', ingredient: ingredient[1] }
  if ((ordinal || /^换(?:一)?道/.test(directive)) && /^(?:菜|别的|其他的)?$/.test(change[1])) {
    return { position, preference: 'any' }
  }
  return null
}

const methods = {
  openSharedMenu() {
    if (!canUse(this) || this.data.sharedMenuBusy) return
    this.setData({ toolsOpen: true, sharedMenuOpen: true })
    return this.loadSharedMenu()
  },
  closeSharedMenu() {
    this._sharedMenuRequest = null
    this._sharedMenuPhrase = null
    this.setData(data)
  },
  closeSharedMenuPanel() {
    this._sharedMenuPhrase = null
    this.closeSharedMenuRequest('menu')
    const editingOption = this.data.sharedMenuSaveSource && this.data.sharedMenuSaveSource.optionId
    this.setData({ ...menuPanel, ...(editingOption ? saveEditor : {}) })
  },
  closeSavedMeals() {
    this.closeSharedMenuRequest('saved')
    const editingToday = this.data.sharedMenuSaveSource && this.data.sharedMenuSaveSource.mealType
    this.setData({ ...savedPanel, ...(editingToday ? saveEditor : {}) })
  },
  closeSharedMenuRequest(panel) {
    if (this._sharedMenuRequest && this._sharedMenuRequest.panel === panel) {
      this._sharedMenuRequest = null
      this.setData({ sharedMenuBusy: '' })
    }
  },
  async sharedMenuOnShow() {
    this._sharedMenuPhrase = null
    this._sharedMenuRequest = null
    if (!this.data.sharedMenuOpen && !this.data.savedMealsOpen) return
    const scope = this._scope
    this.setData({ sharedMenuBusy: '' })
    if (this.data.sharedMenuOpen) await this.loadSharedMenu()
    if (scope === this._scope && this.data.savedMealsOpen) return this.loadSavedMeals()
  },
  sharedMenuCurrent(req) {
    return this._sharedMenuRequest === req && this._scope === req.scope && canUse(this) && isOpen(this, req.panel)
  },
  async sharedMenuRun(panel, payload, fallback, apply) {
    if (!canUse(this) || !isOpen(this, panel) || this.data.sharedMenuBusy) return false
    const req = { scope: this._scope, panel }
    const error = errorKey(panel)
    this._sharedMenuRequest = req
    this.setData({ sharedMenuBusy: payload.op, [error]: '' })
    try {
      const result = await getApp().coupleAction('sharedMenu', payload)
      if (!this.sharedMenuCurrent(req)) return false
      apply(result)
      return true
    } catch (err) {
      if (this.sharedMenuCurrent(req)) this.setData({ [error]: err && err.message || fallback })
      return false
    } finally {
      if (this.sharedMenuCurrent(req)) {
        this._sharedMenuRequest = null
        this.setData({ sharedMenuBusy: '' })
      }
    }
  },
  sharedMenuSet(result) {
    const options = viewOptions(result.options)
    const activeId = result.changedOptionId || this.data.sharedMenuActiveOptionId
    const source = this.data.sharedMenuSaveSource
    const swap = this.data.sharedMenuSwapTarget
    const canSaveOption = !source || !source.optionId || options.some((option) => option.id === source.optionId)
    const canSwapDish = !swap || options.some((option) => option.id === swap.optionId && option.dishIds.includes(swap.dishId))
    this.setData({
      sharedMenuDate: result.date || '',
      sharedMenuOptions: options,
      sharedMenuActiveOptionId: options.some((option) => option.id === activeId) ? activeId : '',
      ...(canSaveOption ? {} : saveEditor),
      ...(canSwapDish ? {} : swapEditor)
    })
  },
  loadSharedMenu() {
    return this.sharedMenuRun('menu', { op: 'get' }, '双人菜单暂时没加载出来', (result) => this.sharedMenuSet(result))
  },
  toggleSharedMenuHeart(event) {
    const option = this.data.sharedMenuOptions.find((item) => item.id === readDataset(event).id)
    if (!option || this.data.sharedMenuBusy || !canUse(this)) return
    this.setData({ sharedMenuActiveOptionId: option.id })
    return this.sharedMenuRun('menu', { op: 'heart', optionId: option.id, liked: !option.hearted },
      '爱心没有保存，请重试', (result) => this.sharedMenuSet(result))
  },
  sharedMenuApplyDraft(result, attachOwner = false) {
    const app = getApp()
    if (result.order) {
      const order = attachOwner ? { ...result.order, creatorOpenId: app.getAccount().openId } : result.order
      if (typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: order }, undefined, true)
      app.globalData.needRefreshOrder = true
      app.globalData.needRefreshOrders = true
    }
    wx.showToast({ title: result.changed ? '已加入待确认点单' : '已在待确认点单', icon: 'none' })
  },
  addSharedMenuDraft(event) {
    const option = this.data.sharedMenuOptions.find((item) => item.id === readDataset(event).id)
    if (!option || this.data.sharedMenuBusy || !canUse(this)) return
    this.setData({ sharedMenuActiveOptionId: option.id })
    return this.sharedMenuRun('menu', {
      op: 'add', optionId: option.id, date: this.data.sharedMenuDate, requestId: requestId()
    }, '没能加入点单，请重试', (result) => this.sharedMenuApplyDraft(result))
  },
  sharedMenuIngredients(event) {
    const { dishes, option } = readDataset(event)
    if (!canUse(this) || this.data.sharedMenuBusy) return
    if (option && this.data.sharedMenuOptions.some((item) => item.id === option)) this.setData({ sharedMenuActiveOptionId: option })
    if (Array.isArray(dishes) && dishes.length && typeof this.openIngredientsForDishes === 'function') {
      return this.openIngredientsForDishes(dishes,{origin:'shared',mealType:'dinner'})
    }
  },
  openSharedMenuSwap(event) {
    const { option, dish } = readDataset(event)
    const target = this.data.sharedMenuOptions.find((item) => item.id === option && item.dishIds.includes(dish))
    if (!target || !this.data.sharedMenuOpen || this.data.sharedMenuBusy || !canUse(this)) return
    const previous = this.data.sharedMenuSwapTarget
    const same = previous && previous.optionId === option && previous.dishId === dish
    this.setData({
      ...swapEditor, sharedMenuError: '', sharedMenuActiveOptionId: option,
      sharedMenuSwapTarget: same ? null : { optionId: option, dishId: dish }
    })
  },
  pickSharedMenuSwap(event) {
    const { preference } = readDataset(event)
    const target = this.data.sharedMenuSwapTarget
    if (!target || this.data.sharedMenuBusy || !canUse(this)) return
    if (preference === 'ingredient') {
      this.setData({ sharedMenuIngredientOpen: true, sharedMenuError: '' })
      return
    }
    if (['any', 'mild'].includes(preference)) return this.swapSharedMenuDish(target, preference)
  },
  typeSharedMenuIngredient(event) {
    if (!this.data.sharedMenuBusy && this.data.sharedMenuIngredientOpen && canUse(this)) {
      this.setData({ sharedMenuIngredient: readText(event), sharedMenuError: '' })
    }
  },
  submitSharedMenuIngredient() {
    if (!this.data.sharedMenuIngredientOpen) return
    return this.swapSharedMenuDish(this.data.sharedMenuSwapTarget, 'ingredient', this.data.sharedMenuIngredient.trim())
  },
  swapSharedMenuDish(target, preference, ingredient) {
    if (!target || this.data.sharedMenuBusy || !canUse(this) ||
        !this.data.sharedMenuOptions.some((item) => item.id === target.optionId && item.dishIds.includes(target.dishId))) return
    if (preference === 'ingredient' && (!ingredient || ingredient.length > textLimit)) {
      this.setData({ sharedMenuError: '请输入 1 到 20 字的食材名称。' })
      return
    }
    const payload = { op: 'swap', optionId: target.optionId, dishId: target.dishId, preference }
    if (preference === 'ingredient') payload.ingredient = ingredient
    return this.sharedMenuRun('menu', payload, '暂时换不了这道菜，请重试', (result) => {
      this.sharedMenuSet(result)
      this.setData(swapEditor)
    })
  },
  swapSharedMenuByPhrase(text) {
    const phrase = parseSwap(text)
    if (!phrase || !canUse(this)) return false
    this.setData({ toolsOpen: true })
    if (this.data.sharedMenuBusy) {
      wx.showToast({ title: '搭配正在处理，请稍后再试', icon: 'none' })
      return true
    }
    this._sharedMenuPhrase = phrase
    this.runSharedMenuPhrase(phrase)
    return true
  },
  async runSharedMenuPhrase(phrase) {
    let loaded = this.data.sharedMenuOpen && this.data.sharedMenuOptions.length > 0
    if (!loaded) loaded = await this.openSharedMenu()
    if (this._sharedMenuPhrase !== phrase) return
    this._sharedMenuPhrase = null
    if (!loaded || !canUse(this)) return
    const options = this.data.sharedMenuOptions
    const option = options.find((item) => item.id === this.data.sharedMenuActiveOptionId) || options[0]
    if (!option) {
      this.setData({ sharedMenuError: '今天还没有能换菜的推荐。' })
      return
    }
    const dish = option.dishes[phrase.position - 1]
    if (!dish) {
      this.setData({ sharedMenuError: '当前搭配没有第 ' + phrase.position + ' 道菜。' })
      return
    }
    return this.swapSharedMenuDish({ optionId: option.id, dishId: dish.id }, phrase.preference, phrase.ingredient)
  },
  openSavedMeals() {
    if (!canUse(this) || this.data.sharedMenuBusy) return
    this.setData({ toolsOpen: true, savedMealsOpen: true })
    return this.loadSavedMeals()
  },
  loadSavedMeals() {
    return this.sharedMenuRun('saved', { op: 'listSaved' }, '常用搭配暂时没加载出来', (result) => this.savedMealsSet(result))
  },
  savedMealsSet(result) {
    this.setData({
      savedMealsDate: result.date || '',
      savedMeals: viewOptions(result.saved).map((item) => ({ ...item, mealLabel: mealLabels[item.mealType] || '' }))
    })
  },
  saveSharedMenuOption(event) {
    const option = this.data.sharedMenuOptions.find((item) => item.id === readDataset(event).id)
    if (!option || this.data.sharedMenuBusy || !this.data.sharedMenuOpen || !canUse(this)) return
    this.setData({
      ...saveEditor, ...swapEditor, sharedMenuError: '', sharedMenuActiveOptionId: option.id,
      sharedMenuSaveSource: { optionId: option.id }
    })
  },
  saveTodayMeal(event) {
    const { meal } = readDataset(event)
    if (!['breakfast', 'dinner'].includes(meal) || this.data.sharedMenuBusy || !canUse(this)) return
    this.setData({
      ...saveEditor, sharedMenuSaveSource: { mealType: meal, label: mealLabels[meal] },
      toolsOpen: true, savedMealsOpen: true, savedMealsError: ''
    }, () => this.scrollToKitchen('#assistant-saved-meals'))
    if (!this.data.savedMealsDate) return this.loadSavedMeals()
  },
  typeSharedMenuSaveName(event) {
    const source = this.data.sharedMenuSaveSource
    if (!source || this.data.sharedMenuBusy || !canUse(this)) return
    this.setData({ sharedMenuSaveName: readText(event), [errorKey(source.optionId ? 'menu' : 'saved')]: '' })
  },
  cancelSharedMenuSave() {
    if (!this.data.sharedMenuBusy) this.setData(saveEditor)
  },
  submitSharedMenuSave() {
    const source = this.data.sharedMenuSaveSource
    if (!source || this.data.sharedMenuBusy || !canUse(this)) return
    const name = this.data.sharedMenuSaveName.trim()
    const panel = source.optionId ? 'menu' : 'saved'
    if (!name || name.length > textLimit) {
      this.setData({ [errorKey(panel)]: '请输入 1 到 20 字的搭配名称。' })
      return
    }
    const selection = source.optionId ? { optionId: source.optionId } : { mealType: source.mealType }
    return this.sharedMenuRun(panel, { op: 'save', name, ...selection }, '常用搭配没有保存，请重试', (result) => {
      this.savedMealsSet(result)
      this.setData({ ...saveEditor, savedMealsOpen: true, savedMealsError: '' })
      wx.showToast({ title: '已保存到常用搭配', icon: 'none' })
    })
  },
  addSavedMealDraft(event) {
    const id = readDataset(event).id
    if (!this.data.savedMealsDate || !this.data.savedMeals.some((item) => item.id === id)) return
    return this.sharedMenuRun('saved', {
      op: 'addSaved', savedId: id, date: this.data.savedMealsDate, requestId: requestId()
    }, '没能生成待确认点单，请重试', (result) => this.sharedMenuApplyDraft(result, true))
  }
}
module.exports = { data, methods }
