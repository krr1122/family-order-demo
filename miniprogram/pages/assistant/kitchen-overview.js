const app = getApp()
const MEAL_LABELS = { breakfast: '午餐', lunch: '午餐', dinner: '晚餐', snack: '加餐', supper: '宵夜' }

function overviewIntent(text) {
  const clean = text.replace(/^(?:布布(?:管家)?)[，,：:\s]*/, '').replace(/[。！？!?\s]+$/, '')
  if (/^(?:(?:看看|打开)?(?:今天|今日)厨房(?:安排)?|(?:今天|今晚)(?:的?(?:厨房|午餐|午饭|晚餐|晚饭|这顿))?(?:怎么安排|有啥安排|有什么安排))$/.test(clean)) return 'today'
  if (/^(?:看看|打开)?(?:菜品排行榜?|四周排行)$/.test(clean)) return 'ranking'
  if (/(?:这周|本周|本星期|这星期|怎么做|如何做|做法|火候|配料)/.test(clean)) return ''
  if (/(?:点得最多|点的最多|最常点|最常吃|吃得最多|吃的最多|最受欢迎|最多好评|最喜欢的菜|最喜欢哪道菜)/.test(clean)) return 'ranking'
  return ''
}

function displayToday(today) {
  const missing = today.missingIngredients || []
  const unknown = today.unknownDishes || []
  const date = new Date(today.date + 'T00:00:00Z')
  return {
    ...today,
    reminders: Array.isArray(today.reminders) ? today.reminders : [],
    dateLabel: Number.isNaN(date.getTime()) ? today.date
      : (date.getUTCMonth() + 1) + '月' + date.getUTCDate() + '日 · 周' + '日一二三四五六'[date.getUTCDay()],
    missingSummary: missing.slice(0, 3).join('、') + (missing.length > 3 ? '等' : ''),
    unknownLabel: unknown.join('、'),
    unknownCount: unknown.length,
    meals: (today.meals || []).map(({ mealType, confirmedDishes, draftOrders }) => ({
      mealType,
      label: MEAL_LABELS[mealType],
      canOrder: mealType === 'breakfast' || mealType === 'dinner',
      hasConfirmed: confirmedDishes.length > 0,
      confirmedDishes,
      draftOrders: draftOrders.map((order, index) => ({ ...order, key: index, dishLabel: order.dishNames.join('、') }))
    }))
  }
}

const data = {
  overviewMode: '', overviewExpanded: true, overviewLoading: false, overviewToday: null,
  overviewRanking: null, overviewError: '', overviewUnknownOpen: false
}

const methods = {
  openKitchenToday() { return this.loadKitchenOverview('today') },
  openKitchenRanking() { return this.loadKitchenOverview('ranking') },
  toggleKitchenOverview() {
    if (this.data.overviewExpanded) return this.setData({ overviewExpanded: false })
    this.setData({ overviewExpanded: true })
    const overview = this.data.overviewMode === 'ranking' ? this.data.overviewRanking : this.data.overviewToday
    if (!overview && !this.data.overviewLoading && !this.data.overviewError) return this.refreshKitchenOverview()
  },
  toggleOverviewUnknown() { this.setData({ overviewUnknownOpen: !this.data.overviewUnknownOpen }) },
  refreshKitchenOverview() {
    if (this.data.overviewMode) return this.loadKitchenOverview(this.data.overviewMode)
  },

  async loadKitchenOverview(op) {
    if (!this._visible || !this.data.paired || !this.isCurrentAccount()) return
    const request = this._overviewRequest = {}
    const isCurrent = () => this._overviewRequest === request && this.isCurrentAccount()
    const field = op === 'today' ? 'overviewToday' : 'overviewRanking'
    this.setData({ overviewMode: op, overviewExpanded: true, overviewLoading: true, overviewError: '', overviewUnknownOpen: false })
    try {
      const result = await app.coupleAction('kitchenOverview', { op })
      if (isCurrent()) this.setData({ [field]: op === 'today' ? displayToday(result) : result })
    } catch (error) {
      if (isCurrent()) this.setData({ overviewError: error.message || '暂时读不到厨房记录，请重试。' })
    } finally {
      if (isCurrent()) this.setData({ overviewLoading: false })
    }
  },

  goTodayOrder(event) {
    const today = this.data.overviewToday
    const mealType = event.currentTarget.dataset.meal
    if (!today || !['breakfast', 'dinner'].includes(mealType)) return
    const target = { date: today.date, mealType, version: app._sessionVersion }
    app.globalData.kitchenOrderTarget = target
    wx.switchTab({
      url: '/pages/order/order',
      fail() {
        if (app.globalData.kitchenOrderTarget === target) app.globalData.kitchenOrderTarget = null
      }
    })
  },

  async goReminder(event) {
    if(!this._visible||this.data.busy||!this.isCurrentAccount())return
    const target=event.currentTarget.dataset.target
    if(target==='week')return this.openWeekBuy()
    if(target==='fridge'){
      this.setData({tableOpen:true})
      if(!this.data.fridgeOpen)await this.refreshFridge()
      if(this._visible&&this.isCurrentAccount())this.scrollToKitchen('#fridge-editor')
      return
    }
    this.goTodayOrder({currentTarget:{dataset:{meal:target}}})
  },
  goTodayShopping() {
    wx.navigateTo({
      url: '/pages/cooking/cooking?section=shopping',
      fail: () => wx.showToast({ title: '采购清单暂时没打开，点入口再试一下吧', icon: 'none' })
    })
  }
}

module.exports = { data, methods, overviewIntent }
