// 【本文件说明】
// // 点单页逻辑：日期切换、餐次Tab、确认/删除订单、云同步。
// 【1.4.0 变更】onLoad 里算 navBarHeight。
const app = getApp()

Page({
  data: {
    navBarHeight: 64,   // 自定义导航栏高度（状态栏+44px）
    currentTab: 'breakfast',
    tabs: [
      { key: 'breakfast', name: '午餐', emoji: '🍚' },
      { key: 'dinner', name: '晚餐', emoji: '🌙' }
    ],
    today: '',
    selectedDate: '',
    dateLabel: '',
    todayDishes: [],
    hasPending: false,
    todayTotal: '0.00',
    confirming: false,
    pendingCount: 0,
    pendingTotal: '0.00',
    // 历史日志
    historyDate: '',
    historyOrders: [],
    historyQueried: false
  },

  onLoad() {
    if (!app.canEnterKitchen()) return
    // 自定义导航栏高度 = 状态栏 + 44px（微信标准）
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ navBarHeight: (info.statusBarHeight || 20) + 44 })
    } catch (e) {}
    var today = this.formatDate(new Date())
    this.setData({ today: today, selectedDate: today })
    this.smartDateNavigate()
    this.updateDateLabel()
  },

  onShow() {
    if (!app.canEnterKitchen()) return
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 })
    }
    // 刷新今天日期（防止跨天）
    var today = this.formatDate(new Date())
    if (today !== this.data.today) {
      this.setData({ today: today })
    }
    const target = app.globalData.kitchenOrderTarget
    app.globalData.kitchenOrderTarget = null
    if (target && target.version === app._sessionVersion) {
      this.setData({ selectedDate: target.date, currentTab: target.mealType })
      this.updateDateLabel()
    } else {
      // 如果当前无订单，定位到最近的预订日期。
      this.smartDateNavigate()
    }
    const loading=this.loadTodayOrders()
    if (this.data.historyDate) {
      this.loadHistory()
    }
    return loading
  },

  async onPullDownRefresh() {
    try { await this.loadTodayOrders() } finally { wx.stopPullDownRefresh() }
  },

  // 智能日期定位
  smartDateNavigate() {
    var today = this.data.today
    var selectedDate = this.data.selectedDate
    var currentTab = this.data.currentTab
    var allOrders = app.getStorageSync('orders') || []

    // 检查当前选中日期是否有订单
    var hasSelectedOrders = false
    for (var i = 0; i < allOrders.length; i++) {
      if (allOrders[i].date === selectedDate && allOrders[i].mealType === currentTab) {
        hasSelectedOrders = true
        break
      }
    }

    // 如果当前日期有订单，不跳转
    if (hasSelectedOrders) return

    // 当前日期无订单，查找最近的有订单的日期
    var futureDates = []
    for (var i = 0; i < allOrders.length; i++) {
      if (allOrders[i].date >= today && allOrders[i].mealType === currentTab) {
        if (futureDates.indexOf(allOrders[i].date) === -1) {
          futureDates.push(allOrders[i].date)
        }
      }
    }

    if (futureDates.length > 0) {
      futureDates.sort()
      // 自动跳转到最近的有订单的日期
      this.setData({ selectedDate: futureDates[0] })
      this.updateDateLabel()
      console.log('[一二布布厨房] 自动跳转到预定日期: ' + futureDates[0])
    }
  },

  switchTab(e) {
    var tab = e.currentTarget.dataset.tab
    if (tab === this.data.currentTab) return
    this.setData({ currentTab: tab })
    this.smartDateNavigate()
    this.updateDateLabel()
    this.loadTodayOrders()
  },

  // 切换日期
  onDateChange(e) {
    this.setData({ selectedDate: e.detail.value })
    this.updateDateLabel()
    this.loadTodayOrders()
  },

  // 回到今天
  backToToday() {
    this.setData({ selectedDate: this.data.today })
    this.updateDateLabel()
    this.loadTodayOrders()
  },

  // 更新日期标签
  updateDateLabel() {
    var selected = this.data.selectedDate
    var today = this.data.today
    var currentTab = this.data.currentTab
    var mealLabel = currentTab === 'breakfast' ? '午餐' : '晚餐'

    if (selected === today) {
      this.setData({ dateLabel: '今日' + mealLabel + '点单' })
    } else if (selected > today) {
      // 未来日期
      var parts = selected.split('-')
      var month = parseInt(parts[1])
      var day = parseInt(parts[2])
      this.setData({ dateLabel: '预定 ' + month + '月' + day + '日' + mealLabel })
    } else {
      // 过去日期
      this.setData({ dateLabel: '历史记录' })
    }
  },

  // 从本地加载订单并异步同步云端（先展示本地缓存秒开，再拉云端合并）
  async loadTodayOrders() {
    this.renderTodayOrders()
    if (this._syncingOrders || this._orderBusy || !app.globalData.cloudReady) return
    this._syncingOrders = true
    try {
      await app.refreshOrders()
      this.renderTodayOrders()
      if (this.data.historyDate) this.renderHistory()
    } catch (err) {
      wx.showToast({ title: '订单同步失败，可下拉重试', icon: 'none' })
    } finally { this._syncingOrders = false }
  },

  renderTodayOrders() {
    var selectedDate = this.data.selectedDate
    var currentTab = this.data.currentTab
    var allOrders = app.getStorageSync('orders') || []
    var todayDishes = []
    var hasPending = false

    for (var i = 0; i < allOrders.length; i++) {
      var order = allOrders[i]
      if (order.date === selectedDate && order.mealType === currentTab) {
        var confirmed = !!order.confirmed
        var editable = !confirmed && (!app.globalData.cloudReady || order.creatorOpenId === app.getUserOpenId())
        if (editable) hasPending = true
        var dishes = order.dishes || []
        for (var j = 0; j < dishes.length; j++) {
          todayDishes.push({
            dishId: dishes[j].dishId,
            name: dishes[j].name,
            price: dishes[j].price || 0,
            confirmed: confirmed,
            editable: editable,
            orderId: order._id,
            _key: (order._id || i) + '_' + dishes[j].dishId,
            _orderIndex: i,
            _dishIndex: j
          })
        }
      }
    }

    var total = app.sumOrderTotal(todayDishes)

    this.setData({
      todayDishes: todayDishes,
      sharedCookNotes: [],
      hasPending: hasPending,
      todayTotal: total.toFixed(2),
      pendingCount: todayDishes.filter(function (d) { return d.editable }).length,
      pendingTotal: app.sumOrderTotal(todayDishes.filter(function (d) { return d.editable })).toFixed(2)
    })
    this.refreshOrderCookNotes(todayDishes)
  },

  async refreshOrderCookNotes(dishes) {
    var key = this._orderCookNotesKey = {}
    var account = typeof app.getAccount === 'function' ? app.getAccount() : null
    if (!account || !account.paired || !app.globalData.cloudReady) return
    var ids = [...new Set(dishes.map(d => d.dishId).filter(id => typeof id === 'string' && id.length))]
    if (!ids.length) return
    try {
      var requests = []
      for (var i = 0; i < ids.length; i += 20) {
        requests.push(app.coupleAction('cookNotes', { op: 'list', dishIds: ids.slice(i, i + 20) }))
      }
      var results = await Promise.all(requests)
      var current = app.getAccount()
      if (this._orderCookNotesKey !== key || !current || current.pairId !== account.pairId ||
          current.memberId !== account.memberId) return
      var sharedCookNotes = [].concat(...results.map(result => result.notes || [])).map(note => ({
        ...note, key: note.dishId + ':' + note.memberId
      }))
      this.setData({ sharedCookNotes })
    } catch (err) {
      // Order use remains available if the extra note request fails.
    }
  },

  async removeTodayDish(e) {
    var dish = this.data.todayDishes[e.currentTarget.dataset.index]
    if (!dish || !dish.editable || this._orderBusy || !app.canEnterKitchen()) return
    if (app.globalData.cloudReady) {
      await this.changeCloudOrder('removeOrderDishes', { orderId: dish.orderId, dishIds: [dish.dishId] }, '已移除')
      return
    }
    var orders = app.getStorageSync('orders') || []
    var order = orders[dish._orderIndex]
    if (!order || order.confirmed) return
    order.dishes = order.dishes.filter(function (item) { return item.dishId !== dish.dishId })
    if (!order.dishes.length) orders.splice(dish._orderIndex, 1)
    else order.totalPrice = app.sumOrderTotal(order.dishes)
    app.setStorageSync('orders', orders)
    this.renderTodayOrders()
    this.refreshTabBadge()
  },

  async changeCloudOrder(action, payload, message) {
    if (this._orderBusy) return
    this._orderBusy = true
    this.setData({ confirming: true })
    try {
      var result = await app.coupleAction(action, payload)
      app.cacheOrderResult(result, payload.orderId, action === 'confirmOrder' && result.changed === true)
      app.globalData.needRefreshOrders = true
      wx.showToast({ title: message, icon: 'success' })
    } catch (err) {
      wx.showToast({ title: err.message || '未保存，请重试', icon: 'none' })
    } finally {
      this._orderBusy = false
      this.setData({ confirming: false })
      this.renderTodayOrders()
      this.refreshTabBadge()
    }
  },

  selectedDraft() {
    var that = this
    return (app.getStorageSync('orders') || []).find(function (order) {
      return order.date === that.data.selectedDate && order.mealType === that.data.currentTab &&
        !order.confirmed && (!app.globalData.cloudReady || order.creatorOpenId === app.getUserOpenId())
    })
  },

  // 确认下单
  // 刷新 tabBar 上的待办红点
  refreshTabBadge() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().refreshBadge()
    }
  },

  async confirmOrder() {
    if (this._orderBusy || !app.canEnterKitchen()) return
    var draft = this.selectedDraft()
    if (!draft) return
    if (app.globalData.cloudReady) {
      await this.changeCloudOrder('confirmOrder', { orderId: draft._id }, '点单成功')
      return
    }
    var date = this.data.selectedDate
    var meal = this.data.currentTab
    var orders = app.getStorageSync('orders') || []
    orders.forEach(function (order) {
      if (order.date === date && order.mealType === meal && !order.confirmed) {
        order.confirmed = true
        order.confirmedTime = new Date().toISOString()
      }
    })
    app.setStorageSync('orders', orders)
    this.renderTodayOrders()
    this.refreshTabBadge()
    wx.showToast({ title: '点单成功', icon: 'success' })
  },

  cancelPreOrder() {
    if (this._orderBusy || !app.canEnterKitchen()) return
    var draft = this.selectedDraft()
    if (!draft) return
    var that = this
    wx.showModal({
      title: '确认取消',
      content: '确定取消 ' + draft.date + ' 的预定吗？',
      success: async function (res) {
        if (!res.confirm) return
        if (app.globalData.cloudReady) {
          await that.changeCloudOrder('cancelDraft', { orderId: draft._id }, '已取消预定')
          return
        }
        var orders = (app.getStorageSync('orders') || []).filter(function (order) {
          return order.confirmed || order.date !== draft.date || order.mealType !== draft.mealType
        })
        app.setStorageSync('orders', orders)
        that.renderTodayOrders()
        that.refreshTabBadge()
        wx.showToast({ title: '已取消预定', icon: 'success' })
      }
    })
  },

  // 选择历史日期
  onHistoryDateChange(e) {
    this.setData({ historyDate: e.detail.value, historyQueried: false })
    this.loadHistory()
  },

  clearHistoryDate() {
    this.setData({ historyDate: '', historyOrders: [], historyQueried: false })
  },

  // 加载历史日志（异步拉取云端合并后显示）
  async loadHistory() {
    var date = this.data.historyDate
    if (!date) return

    if (!this._syncingOrders && app.globalData.cloudReady) {
      try { await app.refreshOrders() } catch (err) {
        wx.showToast({ title: '历史同步失败', icon: 'none' })
      }
    }
    this.renderHistory()
  },

  renderHistory() {
    var date = this.data.historyDate
    if (!date) return
    var allOrders = app.getStorageSync('orders') || []
    var orders = allOrders.filter(function(o) {
      return o.date === date
    })

    var historyOrders = orders.map(function(o) {
      return {
        date: o.date,
        mealType: o.mealType,
        dishes: o.dishes || [],
        total: (o.totalPrice || 0).toFixed(2)
      }
    })

    this.setData({
      historyOrders: historyOrders,
      historyQueried: true
    })
  },

  formatDate(date) {
    var y = date.getFullYear()
    var m = String(date.getMonth() + 1).padStart(2, '0')
    var d = String(date.getDate()).padStart(2, '0')
    return y + '-' + m + '-' + d
  }
})
