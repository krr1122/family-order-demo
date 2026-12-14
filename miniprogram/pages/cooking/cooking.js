// 【本文件说明】
// // 做菜页逻辑：按日期+餐次取订单，把各道菜的 ingredients 去重汇总成买菜清单。
// 【1.4.0 变更】onLoad 里算 navBarHeight。
const app = getApp()

function pad2(n) { return n < 10 ? '0' + n : '' + n }

// 生成 yyyy-MM-dd（与点单页的日期格式保持一致）
function dateStr(offsetDays) {
  var d = new Date()
  d.setDate(d.getDate() + (offsetDays || 0))
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

var DAY_LABELS = ['今天', '明天', '后天']
// key 沿用 breakfast 是为了兼容历史数据，界面上叫「午餐」
var MEALS = [
  { key: 'breakfast', title: '午餐', emoji: '🍚' },
  { key: 'dinner', title: '晚餐', emoji: '🌙' }
]

Page({
  ...require('./companion')(app),
  data: {
    guide:null,clocks:[],timerMinutes:'5',timerError:'',
    navBarHeight: 64,   // 自定义导航栏高度（状态栏+44px）
    offset: 0,
    dayLabels: DAY_LABELS,
    dateText: '',
    cookName: '',
    meals: [],
    ingredients: [],
    totalDishes: 0,
    hasIngredients: false,
    loading: true
  },

  onLoad(options = {}) {
    if (!app.canEnterKitchen()) return
    this.setData({canWeekBuy:!!app.globalData.cloudReady})
    this._openShopping = options.section === 'shopping'
    // 自定义导航栏高度 = 状态栏 + 44px（微信标准）
    try {
      const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      this.setData({ navBarHeight: (info.statusBarHeight || 20) + 44 })
    } catch (e) {}
  },

  onShow() {
    if (!app.canEnterKitchen()) return
    this.restoreTimers()
    this.refresh()
    return this.syncCooking()
  },

  onReady() {
    if (this._openShopping) wx.pageScrollTo({ selector: '#shopping-list', duration: 0 })
  },

  async onPullDownRefresh() {
    try { this.refresh(); await this.syncCooking() } finally { wx.stopPullDownRefresh() }
  },

  // 切换 今天 / 明天 / 后天
  switchDay(e) {
    var offset = Number(e.currentTarget.dataset.offset)
    if (offset === this.data.offset) return
    this.setData({ guide:null, offset: offset, cookName: '' }, () => { this.refresh(); this.syncCooking() })
  },

  shoppingExtras(date) {
    if (!app.globalData.cloudReady || this._extraScope !== app._sessionVersion) return { extras: [], atHome: [] }
    return this._extrasByDate && this._extrasByDate[date] || { extras: [], atHome: [] }
  },

  keepShoppingExtras(date, result) {
    if (this._extraScope !== app._sessionVersion || !this._extrasByDate) {
      this._extraScope = app._sessionVersion
      this._extrasByDate = Object.create(null)
    }
    this._extrasByDate[date] = {
      extras: Array.isArray(result.extras) ? result.extras : [],
      atHome: Array.isArray(result.atHome) ? result.atHome : []
    }
  },

  // 读当天的点单及补充采购，汇总「要做的菜」和「要买的食材」
  refresh() {
    var offset = this.data.offset
    var ds = dateStr(offset)

    var orders = app.getStorageSync('orders') || []
    var dishes = app.getStorageSync('dishes') || []
    var dishMap = Object.create(null)
    dishes.forEach(function (d) { if (d._id) dishMap[d._id] = d })

    var dayOrders = orders.filter(function (o) { return o.date === ds && o.confirmed })
    var picked = (app.getStorageSync('shoppingPicked') || {})[ds] || {}
    var notesByDish = this._notes && this._notes.scope === app._sessionVersion && this._notes.date === ds
      ? this._notes.byDish : Object.create(null)

    var meals = []
    var ingCount = Object.create(null)
    var details = Object.create(null)
    var totalDishes = 0

    MEALS.forEach(function (m) {
      var seen = Object.create(null)
      var list = []
      dayOrders.forEach(function (o) {
        if (o.mealType !== m.key) return
        var arr = o.dishes || []
        arr.forEach(function (item) {
          var nm = item.name || ''
          if (!nm || seen[nm]) return
          seen[nm] = true
          list.push({ name: nm, dishId: item.dishId || '', notes: notesByDish[item.dishId] || [] })
          totalDishes++
          // 从菜品表里找这道菜的食材
          var d = dishMap[item.dishId]
          var ings = d && Array.isArray(d.ingredients) ? d.ingredients : []
          ings.forEach(function (ing) {
            var rec = app.food ? app.food.parse(ing) : {name:typeof ing==='string'?ing.trim():ing&&ing.name}
            var t=rec.name
            if(t && rec.detail)(details[t]||(details[t]=[])).push(rec.detail)
            if (!t) return
            ingCount[t] = (ingCount[t] || 0) + 1
          })
        })
      })
      if (list.length) meals.push({ key: m.key, title: m.title, emoji: m.emoji, dishes: list })
    })

    this.reconcileGuide(meals,ds)
    var shopping = this.shoppingExtras(ds)
    var extras = new Set(shopping.extras)
    var atHome = new Set(shopping.atHome)
    var ingredients = [...new Set(Object.keys(ingCount).concat([...extras]))].filter(function(name) { return !atHome.has(name) }).map(function (name) {
      return {
        name: name, ...(details[name]?{detail:details[name].join(' + ')}:{}), count: ingCount[name] || 0, extra: extras.has(name),
        picked: Object.prototype.hasOwnProperty.call(picked, name) && !!picked[name]
      }
    }).sort(function (a, b) { return b.count - a.count })

    this.setData({
      dateText: ds,
      meals: meals,
      ingredients: ingredients,
      totalDishes: totalDishes,
      hasIngredients: ingredients.length > 0,
      availableIngredientCount: Object.keys(ingCount).concat([...extras]).filter(function(name, i, list) { return atHome.has(name) && list.indexOf(name) === i }).length,
      loading: false
    })
  },

  async syncCooking() {
    if (!app.globalData.cloudReady) return
    var sequence = (this._syncSequence || 0) + 1
    this._syncSequence = sequence
    var date = dateStr(this.data.offset)
    var scope = app._sessionVersion
    try {
      await app.globalData.cloudSyncPromise
      if (scope !== app._sessionVersion || !app.globalData.cloudReady) return
      var db = app.globalData.db
      var data = await Promise.all([
        db.collection('orders').where({ date: date }).get(),
        app.fetchAllCloudDishes(db),
        app.coupleAction('shopping', { op: 'get', date: date }),
        app.coupleAction('dailyCook', { op: 'get', date: date }).catch(function () { return null }),
        app.coupleAction('menuShopping', { op: 'get', date: date }).catch(function () { return null })
      ])
      if (this._syncSequence !== sequence || this._shoppingBusy || scope !== app._sessionVersion) return
      var all = (app.getStorageSync('orders') || []).filter(function (order) { return order.date !== date })
      app.setStorageSync('orders', all.concat(data[0].data || []))
      app.saveDishes(data[1])
      this.setData({ cookName: data[3] && data[3].assignment ? data[3].assignment.displayName : '' })
      if (data[4]) this.keepShoppingExtras(date, data[4])
      this.setPicked(date, data[2].picked || {})
      await this.loadCookNotes(date, sequence, scope, data[0].data || [])
    } catch (err) {
      if (this._syncSequence === sequence && scope === app._sessionVersion) wx.showToast({ title: '同步失败，可下拉重试', icon: 'none' })
    }
  },

  async loadCookNotes(date, sequence, scope, orders) {
    var ids = [...new Set(orders.filter(function (order) { return order.date === date && order.confirmed })
      .flatMap(function (order) { return (order.dishes || []).map(function (dish) { return dish.dishId }) })
      .filter(function (id) { return typeof id === 'string' && id.length > 0 && id.length <= 160 }))].slice(0,100)
    var calls = []
    for (var i = 0; i < ids.length; i += 20) {
      calls.push(app.coupleAction('cookNotes', { op: 'list', dishIds: ids.slice(i, i + 20) }))
    }
    try {
      var results = await Promise.all(calls)
      if (this._syncSequence !== sequence || scope !== app._sessionVersion || date !== dateStr(this.data.offset)) return
      var safeIds = new Set(ids)
      var byDish = Object.create(null)
      results.forEach(function (result) {
        ;(Array.isArray(result.notes) ? result.notes : []).forEach(function (note) {
          if (!note || !safeIds.has(note.dishId) || typeof note.text !== 'string') return
          var entries = byDish[note.dishId] || (byDish[note.dishId] = [])
          entries.push({
            memberId: note.memberId, displayName: note.displayName || '厨房成员', text: note.text
          })
        })
      })
      this._notes = { date: date, scope: scope, byDish: byDish }
      this.refresh()
    } catch (err) {
      // Older backends can still load all core cooking data.
    }
  },

  setPicked(date, picked) {
    var byDate = app.getStorageSync('shoppingPicked') || {}
    byDate[date] = picked
    app.setStorageSync('shoppingPicked', byDate)
    this.refresh()
  },

  async changePicked(name) {
    if (this._shoppingBusy || !app.canEnterKitchen()) return
    var date = dateStr(this.data.offset)
    var scope = app._sessionVersion
    var previous = (app.getStorageSync('shoppingPicked') || {})[date] || {}
    var next = Object.assign(Object.create(null), previous)
    var picked = !Object.prototype.hasOwnProperty.call(next, name)
    this._shoppingBusy = true
    this._syncSequence = (this._syncSequence || 0) + 1
    try {
      if (app.globalData.cloudReady) {
        var result = await app.coupleAction('shopping', {
          date: date, op: name ? 'set' : 'clear', name: name, picked: picked
        })
        next = result.picked || {}
      } else if (!name) {
        next = {}
      } else if (picked) {
        next[name] = true
      } else {
        delete next[name]
      }
      if (scope === app._sessionVersion) this.setPicked(date, next)
    } catch (err) {
      if (scope === app._sessionVersion) wx.showToast({ title: err.message || '未保存，请重试', icon: 'none' })
    } finally {
      this._shoppingBusy = false
    }
  },

  togglePick(e) { return this.changePicked(e.currentTarget.dataset.name) },
  clearPicked() { return this.changePicked('') },

  openWeekBuy(){
    if(app.globalData.cloudReady)wx.navigateTo({url:'/pages/week-buy/week-buy'})
  },
  goManage() {
    wx.switchTab({ url: '/pages/dish-manage/dish-manage' })
  },

  goHome() {
    wx.reLaunch({ url: '/pages/home/home' })
  }
})
