'use strict'

const data = {
  sharedMenuOpen: false, sharedMenuBusy: '', sharedMenuError: '',
  sharedMenuDate: '', sharedMenuOptions: []
}
const readDataset = (event) => event && event.currentTarget && event.currentTarget.dataset || {}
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

const methods = {
  openSharedMenu() {
    if (!this.data.paired) return
    this.setData({ sharedMenuOpen: true })
    return this.loadSharedMenu()
  },
  closeSharedMenu() {
    this._sharedMenuRequest = null
    this.setData({ sharedMenuOpen: false, sharedMenuBusy: '', sharedMenuError: '', sharedMenuDate: '', sharedMenuOptions: [] })
  },
  sharedMenuOnShow() {
    if (!this.data.sharedMenuOpen || !this.data.paired) return
    this._sharedMenuRequest = null
    this.setData({ sharedMenuBusy: '' })
    return this.loadSharedMenu()
  },
  sharedMenuBegin(type) {
    if (!this.data.paired || !this.data.sharedMenuOpen || this.data.sharedMenuBusy) return null
    const scope = currentScope()
    if (!scope || scope !== this._scope) return null
    const req = { scope }
    this._sharedMenuRequest = req
    this.setData({ sharedMenuBusy: type, sharedMenuError: '' })
    return req
  },
  sharedMenuCurrent(req) {
    return this._sharedMenuRequest === req && this._scope === req.scope && currentScope() === req.scope &&
      this._visible !== false && this.data.sharedMenuOpen && this.data.paired
  },
  sharedMenuFinish(req) {
    if (this.sharedMenuCurrent(req)) {
      this._sharedMenuRequest = null
      this.setData({ sharedMenuBusy: '' })
    }
  },
  sharedMenuSet(result) {
    this.setData({ sharedMenuDate: result.date || '', sharedMenuOptions: viewOptions(result.options) })
  },
  async loadSharedMenu() {
    const req = this.sharedMenuBegin('get')
    if (!req) return
    try {
      const result = await getApp().coupleAction('sharedMenu', { op: 'get' })
      if (this.sharedMenuCurrent(req)) this.sharedMenuSet(result)
    } catch (error) {
      if (this.sharedMenuCurrent(req)) this.setData({ sharedMenuError: error.message || '双人菜单暂时没加载出来' })
    } finally {
      this.sharedMenuFinish(req)
    }
  },
  async toggleSharedMenuHeart(event) {
    const id = readDataset(event).id
    const option = this.data.sharedMenuOptions.find((item) => item.id === id)
    const req = option && this.sharedMenuBegin('heart')
    if (!req) return
    try {
      const result = await getApp().coupleAction('sharedMenu', { op: 'heart', optionId: id, liked: !option.hearted })
      if (this.sharedMenuCurrent(req)) this.sharedMenuSet(result)
    } catch (error) {
      if (this.sharedMenuCurrent(req)) this.setData({ sharedMenuError: error.message || '爱心没有保存，请重试' })
    } finally {
      this.sharedMenuFinish(req)
    }
  },
  async addSharedMenuDraft(event) {
    const id = readDataset(event).id
    const option = this.data.sharedMenuOptions.find((item) => item.id === id)
    const req = option && this.sharedMenuBegin('add')
    if (!req) return
    try {
      const app = getApp()
      const result = await app.coupleAction('sharedMenu', {
        op: 'add', optionId: id, date: this.data.sharedMenuDate, requestId: requestId()
      })
      if (this.sharedMenuCurrent(req)) {
        if (result.order) {
          if (typeof app.cacheOrderResult === 'function') app.cacheOrderResult({ data: result.order })
          app.globalData.needRefreshOrder = true
          app.globalData.needRefreshOrders = true
        }
        wx.showToast({ title: result.changed ? '已加入待确认点单' : '已在待确认点单', icon: 'none' })
      }
    } catch (error) {
      if (this.sharedMenuCurrent(req)) this.setData({ sharedMenuError: error.message || '没能加入点单，请重试' })
    } finally {
      this.sharedMenuFinish(req)
    }
  },
  sharedMenuIngredients(event) {
    const dishes = readDataset(event).dishes
    if (Array.isArray(dishes) && dishes.length && typeof this.openIngredientsForDishes === 'function') {
      return this.openIngredientsForDishes(dishes)
    }
  }
}
module.exports = { data, methods }
