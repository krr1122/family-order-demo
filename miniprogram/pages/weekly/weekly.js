const app = getApp()
const meals = ['breakfast', 'dinner']
const inWeek = (order, start, end) => order.date >= start && order.date <= end
const presentOrderId = (order, index) => order._id || [order.date, order.mealType, order.creatorOpenId || '', order.createTime || '', index].join(':')
const sumDishes = (dishes) => app.sumOrderTotal(dishes)

Page({
  data: {
    weekOffset: 0, weekLabel: '', weekDays: [], weeklyTotal: 0,
    loading: true, editMode: false, editSelectedCount: 0, newNotificationCount: 0
  },

  onLoad() {
    if (!app.canEnterKitchen()) return
    this.buildWeek()
  },

  onShow() {
    if (!app.canEnterKitchen()) return
    if (typeof this.getTabBar === 'function' && this.getTabBar()) this.getTabBar().setData({ selected: 2 })
    this.loadWeekOrders()
  },

  onPullDownRefresh() {
    return this.loadWeekOrders().finally(() => wx.stopPullDownRefresh())
  },

  prevWeek() { this.changeWeek(-1) },
  nextWeek() { if (this.data.weekOffset < 0) this.changeWeek(1) },

  changeWeek(offset) {
    if (this._deleting) return
    this.setData({ weekOffset: this.data.weekOffset + offset, editMode: false, editSelectedCount: 0 })
    this.buildWeek()
    this.loadWeekOrders()
  },

  buildWeek() {
    const now = new Date()
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() || 7) + 1 + this.data.weekOffset * 7)
    const dayNames = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
    const days = dayNames.map((dayName, i) => {
      const date = new Date(monday)
      date.setDate(date.getDate() + i)
      const key = this.formatDate(date)
      return { date: key, dayName, dayNum: date.getDate(), isToday: key === this.formatDate(now), breakfast: [], dinner: [], dayTotal: 0 }
    })
    const range = days[0].date.slice(5) + ' ~ ' + days[6].date.slice(5)
    const offset = this.data.weekOffset
    this.setData({ weekDays: days, weekLabel: offset === 0 ? '本周 (' + range + ')' : offset === -1 ? '上周 (' + range + ')' : range })
  },

  formatDate(date) {
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
  },

  async loadWeekOrders() {
    if (!app.canEnterKitchen()) return
    if (this.data.weekDays.length !== 7) this.buildWeek()
    const seq = this._loadSeq = (this._loadSeq || 0) + 1
    const days = this.data.weekDays
    const start = days[0].date
    const end = days[6].date
    const account = app.getAccount()
    const scope = account && account.pairId
    const current = () => {
      const latest = app.getAccount()
      return this._loadSeq === seq && scope === (latest && latest.pairId) &&
        (account && account.openId) === (latest && latest.openId)
    }
    let allOrders = app.getStorageSync('orders') || []
    let orders = allOrders.filter(o => inWeek(o, start, end))
    this.setData({ loading: true })
    try {
      if (app.globalData.cloudReady && app.globalData.db) {
        const db = app.globalData.db
        try {
          if (app.globalData.cloudSyncPromise) await app.globalData.cloudSyncPromise
          if (!current()) return
          const result = await db.collection('orders')
            .where({ date: db.command.gte(start).and(db.command.lte(end)) })
            .orderBy('date', 'asc').limit(100).get()
          if (!Array.isArray(result.data)) throw new Error('无效的周报结果')
          if (!current()) return
          orders = result.data
          // 重读缓存，保留查询期间别的页面写入的其他周；空云结果也清除本周缓存。
          allOrders = app.getStorageSync('orders') || []
          app.setStorageSync('orders', allOrders.filter(o => !inWeek(o, start, end)).concat(orders))
        } catch (error) {
          if (current() && !this._deleting) wx.showToast({ title: '同步失败，显示本机缓存', icon: 'none' })
        }
      }
      if (!current()) return
      const next = days.map(day => Object.assign({}, day, { breakfast: [], dinner: [], dayTotal: 0 }))
      const byDate = new Map(next.map(day => [day.date, day]))
      orders.forEach((order, index) => {
        const day = byDate.get(order.date)
        if (!day || !meals.includes(order.mealType)) return
        const orderId = presentOrderId(order, index)
        ;(order.dishes || []).forEach((dish, line) => {
          day[order.mealType].push(Object.assign({}, dish, { orderId, _key: orderId + ':' + line, _selected: false }))
        })
      })
      next.forEach(day => { day.dayTotal = sumDishes(day.breakfast.concat(day.dinner)) })
      const weeklyTotal = app.toFixed1(next.reduce((total, day) => total + day.dayTotal, 0))
      const valid=orders.filter(o=>byDate.has(o.date)&&meals.includes(o.mealType)&&o.dishes?.length)
      const confirmed=valid.filter(o=>o.confirmed)
      const mealCount=new Set(confirmed.map(o=>o.date+'/'+o.mealType)).size
      const variety=new Set(confirmed.flatMap(o=>o.dishes.map(d=>d.dishId||d.name))).size
      const draftCount=valid.filter(o=>!o.confirmed).length
      this.setData({weekDays:next,weeklyTotal,mealCount,variety,draftCount,loading:false,editSelectedCount:0})
      this.checkNewNotifications()
    } finally {
      if (current()) this.setData({ loading: false })
    }
  },

  async checkNewNotifications() {
    if (!app.globalData.cloudReady || !app.globalData.db || this._readingNotices) return
    const seq = this._noticeSeq = (this._noticeSeq || 0) + 1
    const account = app.getAccount()
    try {
      const result = await app.globalData.db.collection('notifications')
        .where({ read: false }).orderBy('createTime', 'desc').limit(20).get()
      const latest = app.getAccount()
      if (!latest || !account || account.pairId !== latest.pairId || seq !== this._noticeSeq) return
      this.setData({ newNotificationCount: (result.data || []).length })
    } catch (error) {
      console.warn('通知刷新失败', error)
    }
  },

  async markNotificationsRead() {
    if (!app.canEnterKitchen() || !app.globalData.cloudReady || !app.globalData.db || this._readingNotices) return
    this._readingNotices = true
    this._noticeSeq = (this._noticeSeq || 0) + 1
    const db = app.globalData.db
    try {
      const result = await db.collection('notifications').where({ read: false }).limit(50).get()
      await Promise.all((result.data || []).map(doc => db.collection('notifications').doc(doc._id).update({ data: { read: true } })))
    } catch (error) {
      wx.showToast({ title: '未能清除通知，请重试', icon: 'none' })
    } finally {
      this._readingNotices = false
      this.checkNewNotifications()
    }
  },

  onDishLongPress() {
    if (this.data.editMode || this._deleting) return
    this.setData({ editMode: true })
    if (wx.vibrateShort) wx.vibrateShort({ type: 'medium' })
  },

  // 不带订单 ID 的旧页面只能对唯一匹配执行操作，避免误删伴侣的同名菜。
  findDish(dataset) {
    const day = this.data.weekDays.find(item => item.date === dataset.date)
    if (!day || !meals.includes(dataset.meal)) return null
    const hits = day[dataset.meal].filter(dish => dish.dishId === dataset.dishId &&
      (!dataset.orderId || dish.orderId === dataset.orderId))
    return hits.length === 1 ? hits[0] : null
  },

  onSelectDish(e) {
    if (!this.data.editMode || this._deleting) return
    const dish = this.findDish(e.currentTarget.dataset)
    if (!dish) return
    dish._selected = !dish._selected
    const count = this.data.weekDays.reduce((total, day) => total + day.breakfast.concat(day.dinner).filter(item => item._selected).length, 0)
    this.setData({ weekDays: this.data.weekDays, editSelectedCount: count })
  },

  exitEditMode() {
    this.data.weekDays.forEach(day => day.breakfast.concat(day.dinner).forEach(dish => { dish._selected = false }))
    this.setData({ editMode: false, editSelectedCount: 0, weekDays: this.data.weekDays })
  },

  onDeleteDish(e) {
    const dataset = e.currentTarget.dataset
    const dish = this.findDish(dataset)
    if (!dish) return
    return this.deleteDishes([{ date: dataset.date, meal: dataset.meal, orderId: dish.orderId, dishId: dish.dishId }])
  },

  batchDeleteSelected() {
    const selected = []
    this.data.weekDays.forEach(day => meals.forEach(meal => day[meal].forEach(dish => {
      if (dish._selected) selected.push({ date: day.date, meal, orderId: dish.orderId, dishId: dish.dishId })
    })))
    if (!selected.length || this._deleting) return
    wx.showModal({
      title: '批量删除', content: '确定删除 ' + selected.length + ' 项吗？', confirmText: '删除',
      success: result => { if (result.confirm) this.deleteDishes(selected) }
    })
  },

  async deleteDishes(selected) {
    if (this._deleting || !app.canEnterKitchen()) return
    this._deleting = true
    this._loadSeq = (this._loadSeq || 0) + 1
    const byOrder = new Map()
    selected.forEach(item => {
      if (!byOrder.has(item.orderId)) byOrder.set(item.orderId, new Set())
      byOrder.get(item.orderId).add(item.dishId)
    })
    let failed = 0
    try {
      const db = app.globalData.cloudReady && app.globalData.db
      if (db) {
        // 串行处理同一订单；每单只提交一次，避免一次批删中互相覆盖。
        for (const [id, ids] of byOrder.entries()) {
          try {
            await app.coupleAction('removeOrderDishes', { orderId: id, dishIds: Array.from(ids) })
          } catch (error) {
            failed++
          }
        }
        app.globalData.needRefreshOrders = true
      } else {
        const days = this.data.weekDays
        const start = days[0].date
        const end = days[6].date
        let weekIndex = 0
        const stored = app.getStorageSync('orders') || []
        const updates = stored.reduce((items, order) => {
          if (!inWeek(order, start, end)) { items.push(order); return items }
          const ids = byOrder.get(presentOrderId(order, weekIndex++))
          if (!ids) { items.push(order); return items }
          const dishes = (order.dishes || []).filter(dish => !ids.has(dish.dishId))
          if (dishes.length) items.push(Object.assign({}, order, { dishes, totalPrice: sumDishes(dishes) }))
          return items
        }, [])
        app.setStorageSync('orders', updates)
      }
      this.exitEditMode()
      await this.loadWeekOrders()
      wx.showToast({ title: failed ? failed === byOrder.size ? '删除失败，请重试' : '部分未删除，请重试' : '已删除', icon: failed ? 'none' : 'success' })
    } catch (error) {
      wx.showToast({ title: '删除失败，请重试', icon: 'none' })
    } finally {
      this._deleting = false
    }
  }
})
